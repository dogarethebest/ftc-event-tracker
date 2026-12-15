
import express from 'express';
import ftcApi from './backend/ftcApiUtilities.js';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import crypto from 'node:crypto';

const configpath = path.resolve('./.env');
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));

const port = config.port || 3000;

const turnstileEnabled = config.cloudflare.Turnstile.enabled;
const turnstileSiteKey = config.cloudflare.Turnstile.siteKey;
const turnstileSecretKey = config.cloudflare.Turnstile.secretKey;
const turnstileSessionSecret = config.cloudflare.Turnstile.sessionSecret;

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

        const result = await ftcApi.getQualTeamSchedule(
            eventCode,
            teamNumber
        );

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

        const result = await ftcApi.getPlayoffTeamSchedule(
            eventCode,
            teamNumber
        );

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
});