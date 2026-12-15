import fs from 'node:fs';
import YAML from 'yaml';
import path from 'node:path';
import logging from './loging.js';

const configpath = path.resolve("./.env");
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));

async function base(path,baseurl="https://ftc-api.firstinspires.org/v2.0/2026") {
    const key = config.apiKey;
    const response = await fetch(baseurl+path, {
      method: 'GET',
      headers: {
        'Authorization': "Basic "+key,
      }
    });
    logging('info', `API Request: ${baseurl}${path} - Status: ${response.status}`);
    return await response.json();
}
async function getTeamEvents(teamnumber) {  
  return await base("/events?teamNumber="+teamnumber);
}
async function getQualTeamSchedule(eventCode, teamnumber){
  return await base("/schedule/"+eventCode+"?tournamentLevel=qual&teamNumber="+teamnumber);
}
async function getPlayoffTeamSchedule(eventCode, teamnumber){
  return await base("/schedule/"+eventCode+"?tournamentLevel=playoff&teamNumber="+teamnumber);
}
async function getTeamInfo(teamnumber) {
    const params = new URLSearchParams({
        teamNumber: String(teamnumber)
    });

    return await base(`/teams?${params}`);
}

const ftcApi = {
    getTeamEvents,
    getQualTeamSchedule,
    getPlayoffTeamSchedule,
    getTeamInfo
};
export default ftcApi;