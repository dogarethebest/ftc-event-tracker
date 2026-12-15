
import express from 'express';
import ftcApi from './backend/ftcApiUtilities.js';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import crypto from 'node:crypto';

const configpath = path.resolve('./.env');
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));

const port = config.port || 3000;

const turnstileConfig = config.cloudflare?.Turnstile ?? {};

const turnstileEnabled = turnstileConfig.enabled ?? false;
const turnstileSiteKey = turnstileConfig.siteKey;
const turnstileSecretKey = turnstileConfig.secretKey;
const turnstileSessionSecret = turnstileConfig.sessionSecret;

const SESSION_DURATION = 30 * 60 * 1000;

const app = express();

app.use(express.json());
app.use(express.static('public'));

// -------------------------
// Configuration validation
// -------------------------

if (turnstileEnabled) {
    if (!turnstileSiteKey || !turnstileSecretKey) {
        throw new Error(
            'Turnstile is enabled but the site key or secret key is missing.'
        );
    }

    if (
        typeof turnstileSessionSecret !== 'string' ||
        turnstileSessionSecret.length < 32
    ) {
        throw new Error(
            'Turnstile sessionSecret must contain at least 32 characters.'
        );
    }
}

const cacheConfig = config.cloudflare?.Cache ?? {};

const CACHE_DEFAULTS = {
    enabled: true,
    finishedEvent: 31536000,
    ongoingEvent: 300,
    noUpcomingEvents: 604800,
    unknownEvent: 300,
    metadataCacheSeconds: 300,

    upcoming: {
        enabled: true,
        defaultFraction: 0.9,
        rules: [],
        minimumTTL: 30,
        maximumTTL: 2592000
    }
};

function getCacheSettings() {
    return {
        ...CACHE_DEFAULTS,
        ...cacheConfig,

        upcoming: {
            ...CACHE_DEFAULTS.upcoming,
            ...(cacheConfig.upcoming ?? {})
        }
    };
}

function validateCacheConfig() {
    const settings = getCacheSettings();

    const durations = [
        'finishedEvent',
        'ongoingEvent',
        'noUpcomingEvents',
        'unknownEvent',
        'metadataCacheSeconds'
    ];

    for (const key of durations) {
        const value = settings[key];

        if (!Number.isFinite(value) || value < 0) {
            throw new Error(`Invalid Cloudflare Cache setting: ${key}`);
        }
    }

    const upcoming = settings.upcoming;

    if (
        !Number.isFinite(upcoming.defaultFraction) ||
        upcoming.defaultFraction <= 0 ||
        upcoming.defaultFraction > 1
    ) {
        throw new Error(
            'Cache defaultFraction must be greater than 0 and at most 1.'
        );
    }

    if (
        !Number.isFinite(upcoming.minimumTTL) ||
        upcoming.minimumTTL < 0 ||
        !Number.isFinite(upcoming.maximumTTL) ||
        upcoming.maximumTTL < upcoming.minimumTTL
    ) {
        throw new Error('Invalid upcoming event TTL limits.');
    }

    if (!Array.isArray(upcoming.rules)) {
        throw new Error('Cache upcoming.rules must be an array.');
    }

    for (const rule of upcoming.rules) {
        if (
            !Number.isFinite(rule.within) ||
            rule.within <= 0 ||
            !Number.isFinite(rule.fraction) ||
            rule.fraction <= 0 ||
            rule.fraction > 1
        ) {
            throw new Error('Invalid upcoming event cache rule.');
        }
    }
}

validateCacheConfig();

// -------------------------
// Event date helpers
// -------------------------

function parseEventDate(value, timezone = 'UTC') {
    if (!value || typeof value !== 'string') {
        return null;
    }

    // Dates containing an explicit timezone can be parsed directly.
    if (/[zZ]|[+-]\d{2}:\d{2}$/.test(value)) {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    const match = value.match(
        /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/
    );

    if (!match) {
        return null;
    }

    const [
        ,
        year,
        month,
        day,
        hour = '0',
        minute = '0',
        second = '0'
    ] = match;

    const parts = {
        year: Number(year),
        month: Number(month),
        day: Number(day),
        hour: Number(hour),
        minute: Number(minute),
        second: Number(second)
    };

    const utcGuess = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second
    );

    try {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23'
        });

        const formatted = formatter.formatToParts(new Date(utcGuess));

        const localParts = {};

        for (const part of formatted) {
            if (part.type !== 'literal') {
                localParts[part.type] = Number(part.value);
            }
        }

        const representedAsUTC = Date.UTC(
            localParts.year,
            localParts.month - 1,
            localParts.day,
            localParts.hour,
            localParts.minute,
            localParts.second
        );

        const offset = representedAsUTC - utcGuess;

        return new Date(utcGuess - offset);

    } catch {
        return null;
    }
}

function getEventStart(event) {
    return parseEventDate(
        event.dateStart,
        event.timezone || 'UTC'
    );
}

function getEventEnd(event) {
    const end = parseEventDate(
        event.dateEnd,
        event.timezone || 'UTC'
    );

    if (!end) {
        return null;
    }

    // FIRST commonly represents all-day event dates as midnight.
    // Treat midnight end dates as inclusive through that calendar day.
    if (
        typeof event.dateEnd === 'string' &&
        /T00:00:00(?:\.000)?$/.test(event.dateEnd)
    ) {
        end.setTime(end.getTime() + 86400000 - 1);
    }

    return end;
}

// -------------------------
// Dynamic cache calculation
// -------------------------

function calculateUpcomingTTL(start, now = Date.now()) {
    const settings = getCacheSettings();
    const upcoming = settings.upcoming;

    if (!upcoming.enabled) {
        return settings.unknownEvent;
    }

    const remaining = (start.getTime() - now) / 1000;

    if (remaining <= 0) {
        return settings.ongoingEvent;
    }

    let fraction = upcoming.defaultFraction;

    const rules = [...upcoming.rules]
        .sort((a, b) => a.within - b.within);

    for (const rule of rules) {
        if (remaining <= rule.within) {
            fraction = rule.fraction;
            break;
        }
    }

    const calculated = remaining * fraction;

    return Math.floor(
        Math.max(
            upcoming.minimumTTL,
            Math.min(upcoming.maximumTTL, calculated)
        )
    );
}

function calculateEventTTL(event, now = Date.now()) {
    const settings = getCacheSettings();

    if (!settings.enabled) {
        return 0;
    }

    const start = getEventStart(event);
    const end = getEventEnd(event);

    if (!start || !end) {
        return settings.unknownEvent;
    }

    if (end.getTime() < now) {
        return settings.finishedEvent;
    }

    if (start.getTime() <= now) {
        return settings.ongoingEvent;
    }

    return calculateUpcomingTTL(start, now);
}

function calculateTeamEventsTTL(events = []) {
    const settings = getCacheSettings();

    if (!settings.enabled) {
        return 0;
    }

    const now = Date.now();

    const datedEvents = events
        .map(event => ({
            event,
            start: getEventStart(event),
            end: getEventEnd(event)
        }))
        .filter(item => item.start && item.end);

    const ongoing = datedEvents.find(item =>
        item.start.getTime() <= now &&
        item.end.getTime() >= now
    );

    if (ongoing) {
        return settings.ongoingEvent;
    }

    const upcoming = datedEvents
        .filter(item => item.start.getTime() > now)
        .sort((a, b) => a.start - b.start);

    if (upcoming.length > 0) {
        return calculateUpcomingTTL(upcoming[0].start, now);
    }

    // The team-events list must refresh periodically even when
    // every currently known event has finished.
    if (events.length === 0 || datedEvents.length > 0) {
        return settings.noUpcomingEvents;
    }

    return settings.unknownEvent;
}

// -------------------------
// Cloudflare cache headers
// -------------------------

function setCacheHeaders(res, ttl) {
    const settings = getCacheSettings();

    if (!settings.enabled || !Number.isFinite(ttl) || ttl <= 0) {
        res.set({
            'Cache-Control': 'no-store',
            'Cloudflare-CDN-Cache-Control': 'no-store',
            'CDN-Cache-Control': 'no-store'
        });

        return;
    }

    const safeTTL = Math.floor(ttl);

    res.set({
        'Cache-Control': `public, max-age=0, s-maxage=${safeTTL}`,
        'Cloudflare-CDN-Cache-Control': `public, max-age=${safeTTL}`,
        'CDN-Cache-Control': `public, max-age=${safeTTL}`
    });
}

// -------------------------
// Event metadata cache
// -------------------------

const eventMetadataCache = new Map();

async function getTeamEventMetadata(teamNumber) {
    const settings = getCacheSettings();
    const now = Date.now();

    const cached = eventMetadataCache.get(String(teamNumber));

    if (cached && cached.expires > now) {
        return cached.events;
    }

    const result = await ftcApi.getTeamEvents(teamNumber);
    const events = result.events || [];

    if (settings.metadataCacheSeconds > 0) {
        eventMetadataCache.set(String(teamNumber), {
            events,
            expires: now + settings.metadataCacheSeconds * 1000
        });
    }

    // Remove expired entries to keep the map from growing indefinitely.
    for (const [key, value] of eventMetadataCache) {
        if (value.expires <= now) {
            eventMetadataCache.delete(key);
        }
    }

    return events;
}

async function findTeamEvent(teamNumber, eventCode) {
    try {
        const events = await getTeamEventMetadata(teamNumber);

        return events.find(event =>
            String(event.code).toLowerCase() ===
            String(eventCode).toLowerCase()
        ) ?? null;

    } catch (error) {
        console.warn(
            `Unable to retrieve event metadata for team ${teamNumber}:`,
            error.message
        );

        return null;
    }
}

// -------------------------
// Session helpers
// -------------------------

function createTurnstileSession() {
    const expires = Date.now() + SESSION_DURATION;
    const payload = String(expires);

    const signature = crypto
        .createHmac('sha256', turnstileSessionSecret)
        .update(payload)
        .digest('hex');

    return `${payload}.${signature}`;
}

function validateTurnstileSession(session) {
    if (!session || !turnstileSessionSecret) {
        return false;
    }

    const [expires, signature] = session.split('.');

    if (
        !expires ||
        !signature ||
        !/^\d+$/.test(expires) ||
        !/^[a-f0-9]{64}$/i.test(signature)
    ) {
        return false;
    }

    if (Number(expires) <= Date.now()) {
        return false;
    }

    const expected = crypto
        .createHmac('sha256', turnstileSessionSecret)
        .update(expires)
        .digest();

    const received = Buffer.from(signature, 'hex');

    return received.length === expected.length &&
        crypto.timingSafeEqual(received, expected);
}

function getCookie(req, name) {
    const cookies = req.headers.cookie || '';

    for (const cookie of cookies.split(';')) {
        const separator = cookie.indexOf('=');

        if (separator === -1) continue;

        const key = cookie.slice(0, separator).trim();
        const value = cookie.slice(separator + 1).trim();

        if (key === name) {
            try {
                return decodeURIComponent(value);
            } catch {
                return null;
            }
        }
    }

    return null;
}

// -------------------------
// Cloudflare Siteverify
// -------------------------

async function verifyTurnstileToken(token) {
    if (
        typeof token !== 'string' ||
        token.length === 0 ||
        token.length > 2048
    ) {
        return false;
    }

    const body = new URLSearchParams({
        secret: turnstileSecretKey,
        response: token
    });

    const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body,
            signal: AbortSignal.timeout(10000)
        }
    );

    if (!response.ok) {
        throw new Error(
            `Cloudflare Siteverify returned HTTP ${response.status}`
        );
    }

    const result = await response.json();

    if (!result.success) {
        console.warn(
            'Turnstile verification failed:',
            result['error-codes']
        );

        return false;
    }

    return true;
}

// -------------------------
// Public Turnstile config
// -------------------------

app.get('/api/Turnstile', (req, res) => {
    res.set('Cache-Control', 'public, max-age=0, s-maxage=3600');

    res.json({
        enabled: turnstileEnabled,
        siteKey: turnstileSiteKey
    });
});

// -------------------------
// Turnstile verification
// -------------------------

app.post('/api/Turnstile/verify', async (req, res) => {
    if (!turnstileEnabled) {
        return res.json({ success: true });
    }

    try {
        const valid = await verifyTurnstileToken(req.body?.token);

        if (!valid) {
            return res.status(403).json({
                success: false,
                error: 'Turnstile verification failed.'
            });
        }

        const session = createTurnstileSession();

        res.cookie('ftc_turnstile_session', session, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            maxAge: SESSION_DURATION,
            path: '/api'
        });

        return res.json({ success: true });

    } catch (error) {
        console.error('Turnstile verification error:', error);

        return res.status(500).json({
            success: false,
            error: 'Unable to verify security challenge.'
        });
    }
});

// -------------------------
// Turnstile protection
// -------------------------

function requireTurnstile(req, res, next) {
    if (!turnstileEnabled) {
        return next();
    }

    const session = getCookie(
        req,
        'ftc_turnstile_session'
    );

    if (!validateTurnstileSession(session)) {
        return res.status(403).json({
            error: 'Security verification required.',
            code: 'TURNSTILE_REQUIRED'
        });
    }

    next();
}

// Protect FTC API routes below this point.
// Cloudflare cache hits do not reach this middleware.
app.use('/api', requireTurnstile);

// -------------------------
// Team events
// -------------------------

app.get('/api/events', async (req, res) => {
    try {
        const { teamNumber } = req.query;

        if (!teamNumber) {
            return res.status(400).json({
                error: 'Missing teamNumber parameter'
            });
        }

        const result = await ftcApi.getTeamEvents(teamNumber);

        const events = result.events || [];
        const ttl = calculateTeamEventsTTL(events);

        setCacheHeaders(res, ttl);

        res.json(result);

    } catch (error) {
        handleError(res, error);
    }
});

// -------------------------
// Qualification schedule
// -------------------------

app.get('/api/schedule/qual', async (req, res) => {
    try {
        const { eventCode, teamNumber } = req.query;

        if (!eventCode || !teamNumber) {
            return res.status(400).json({
                error: 'Missing eventCode or teamNumber parameter'
            });
        }

        const [result, event] = await Promise.all([
            ftcApi.getQualTeamSchedule(eventCode, teamNumber),
            findTeamEvent(teamNumber, eventCode)
        ]);

        const ttl = event
            ? calculateEventTTL(event)
            : getCacheSettings().unknownEvent;

        setCacheHeaders(res, ttl);

        res.json(result);

    } catch (error) {
        handleError(res, error);
    }
});

// -------------------------
// Playoff schedule
// -------------------------

app.get('/api/schedule/playoff', async (req, res) => {
    try {
        const { eventCode, teamNumber } = req.query;

        if (!eventCode || !teamNumber) {
            return res.status(400).json({
                error: 'Missing eventCode or teamNumber parameter'
            });
        }

        const [result, event] = await Promise.all([
            ftcApi.getPlayoffTeamSchedule(eventCode, teamNumber),
            findTeamEvent(teamNumber, eventCode)
        ]);

        const ttl = event
            ? calculateEventTTL(event)
            : getCacheSettings().unknownEvent;

        setCacheHeaders(res, ttl);

        res.json(result);

    } catch (error) {
        handleError(res, error);
    }
});

// -------------------------
// Health check
// -------------------------

app.get('/api/health', (req, res) => {
    res.json({ status: 'online' });
});

// -------------------------
// Error handling
// -------------------------

function handleError(res, error) {
    console.error(error);

    res.status(error.status || 500).json({
        error: error.message || 'Internal server error'
    });
}

// -------------------------
// Start server
// -------------------------

app.listen(port, '0.0.0.0', () => {
    console.log(`FTC API server running on port ${port}`);

    console.log(
        `Cloudflare Turnstile: ${turnstileEnabled ? 'Enabled' : 'Disabled'}`
    );

    console.log(
        `Cloudflare caching: ${getCacheSettings().enabled ? 'Enabled' : 'Disabled'}`
    );
});
