import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import express from 'express';
import YAML from 'yaml';

import loging from './code/loging.js';
import cacheConfiglib from './code/cacheConfig.js';
import ftcApi from './code/ftcApiUtilities.js';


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

function logDebug(level, content) {
    loging(level, content);
}

// -------------------------
// Configuration validation
// -------------------------

if (turnstileEnabled) {
    if (!turnstileSiteKey || !turnstileSecretKey) {
        throw new Error(
            'Turnstile is enabled but the site key or secret key is missing.'
        );
        logDebug('error', 'Turnstile is enabled but the site key or secret key is missing.');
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


cacheConfiglib.validateCacheConfig();


function setCacheHeaders(res, ttlSeconds) {
    cacheConfiglib.setCacheHeaders(res, ttlSeconds);
}
function calculateEventTTL(event) {
    return cacheConfiglib.calculateEventTTL(event);
}
function calculateTeamEventsTTL(events) {
    return cacheConfiglib.calculateTeamEventsTTL(events);
}
function getCacheSettings() {
    return cacheConfiglib.getCacheSettings();
}
    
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
        logDebug('warn', `Unable to retrieve event metadata for team ${teamNumber}: ${error.message}`);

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
        logDebug('warn', `Turnstile verification failed: ${result['error-codes']}`);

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
        logDebug('error', `Turnstile verification error: ${error.message}`);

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
// Team information
// -------------------------

app.get('/api/team', async (req, res) => {
    try {
        const { teamNumber } = req.query;

        if (!teamNumber || !/^\d+$/.test(String(teamNumber))) {
            return res.status(400).json({
                error: 'Missing or invalid teamNumber parameter'
            });
        }

        const result = await ftcApi.getTeamInfo(teamNumber);

        const team = result.teams?.find(
            item => Number(item.teamNumber) === Number(teamNumber)
        );

        if (!team) {
            return res.status(404).json({
                error: 'Team not found.'
            });
        }

        // Team names rarely change, so cache for one day.
        setCacheHeaders(res, 86400);

        res.json({
            teamNumber: team.teamNumber,
            nameFull: team.nameFull,
            nameShort: team.nameShort
        });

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
    logDebug('error', error);

    res.status(error.status || 500).json({
        error: error.message || 'Internal server error'
    });
}

// -------------------------
// Start server
// -------------------------

app.listen(port, '0.0.0.0', () => {
    logDebug('info', `FTC API server running on port ${port}`);

    logDebug('info', `Cloudflare Turnstile: ${turnstileEnabled ? 'Enabled' : 'Disabled'}`);

    logDebug('info', `Cloudflare caching: ${getCacheSettings().enabled ? 'Enabled' : 'Disabled'}`);
});
