import loging from './loging.js';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const configpath = path.resolve('./.env');
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));
const cacheConfig = config.cloudflare?.Cache ?? {};

function logDebug(level, content) {
    loging(level, content);
}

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
function getEventStart(event) {
    if (!event?.dateStart) return null;

    const date = new Date(event.dateStart);
    return Number.isNaN(date.getTime()) ? null : date;
}

function getEventEnd(event) {
    if (!event?.dateEnd) return null;

    const date = new Date(event.dateEnd);
    return Number.isNaN(date.getTime()) ? null : date;
}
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
        logDebug('info', `Cache is disabled. TTL: 0`);
    }

    const start = getEventStart(event);
    const end = getEventEnd(event);

    if (!start || !end) {
        return settings.unknownEvent;
        logDebug('warn', `Event ${event.code} has invalid start or end date. TTL: ${settings.unknownEvent}`);
    }

    if (end.getTime() < now) {
        return settings.finishedEvent;
        logDebug('info', `Event ${event.code} has finished. TTL: ${settings.finishedEvent}`);
    }

    if (start.getTime() <= now) {
        return settings.ongoingEvent;
        logDebug('info', `Event ${event.code} is ongoing. TTL: ${settings.ongoingEvent}`);
    }

    return calculateUpcomingTTL(start, now);
}

function calculateTeamEventsTTL(events = []) {
    const settings = getCacheSettings();

    if (!settings.enabled) {
        logDebug('info', `Cache is disabled. TTL: 0`);  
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
        logDebug('info', `Found ongoing event. TTL: ${settings.ongoingEvent}`);
        return settings.ongoingEvent;
    }

    const upcoming = datedEvents
        .filter(item => item.start.getTime() > now)
        .sort((a, b) => a.start - b.start);

    if (upcoming.length > 0) {
        logDebug('info', `Found upcoming event. TTL: ${calculateUpcomingTTL(upcoming[0].start, now)}`);
        return calculateUpcomingTTL(upcoming[0].start, now);
    }

    // The team-events list must refresh periodically even when
    // every currently known event has finished.
    if (events.length === 0 || datedEvents.length > 0) {
        logDebug('info', `No upcoming events found. TTL: ${settings.noUpcomingEvents}`);
        return settings.noUpcomingEvents;
    }

    logDebug('info', `Unknown event state. TTL: ${settings.unknownEvent}`);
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
    logDebug('info', `Setting cache headers with TTL: ${safeTTL}`);
    logDebug('info', `Cache-Control: public, max-age=0, s-maxage=${safeTTL}`);
    logDebug('info', `Cloudflare-CDN-Cache-Control: public, max-age=${safeTTL}`);
    res.set({
        'Cache-Control': `public, max-age=0, s-maxage=${safeTTL}`,
        'Cloudflare-CDN-Cache-Control': `public, max-age=${safeTTL}`,
        'CDN-Cache-Control': `public, max-age=${safeTTL}`
    });
}
export default {
    getCacheSettings,
    validateCacheConfig,
    calculateUpcomingTTL,
    calculateEventTTL,
    calculateTeamEventsTTL,
    setCacheHeaders
};