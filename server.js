import express from 'express';
import ftcApi from './backend/ftcApiUtilities.js';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const configpath = path.resolve('./.env');
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));
const port = config.port || 3000;

const app = express();

app.use(express.json());
app.use(express.static('public'));

// Team events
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

// Qualification schedule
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

// Playoff schedule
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

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'online' });
});

function handleError(res, error) {
    console.error(error);

    res.status(error.status || 500).json({
        error: error.message || 'Internal server error'
    });
}

app.listen(port, '0.0.0.0', () => {
    console.log(`FTC API server running on port ${port}`);
});
