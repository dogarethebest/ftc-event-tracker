import express from 'express';
import ftcApi from './backend.js';

const configpath = pathresolve("./.env");
const port = config.port;

app.get('/schedule/qual/:eventCode/:teamNumber', async (req, res) => {
    try {
        const data = await ftcApi.getQualTeamSchedule(
            req.params.eventCode,
            req.params.teamNumber
        );

        const ttl = getScheduleCacheTTL(data);

        res.set({
            'Cache-Control': `public, max-age=${ttl}, s-maxage=${ttl}`,
            'X-Cache-TTL': ttl
        });

        res.json(data);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'FTC API request failed' });
    }
});

app.listen(port);