import fs from 'node:fs';
import YAML from 'yaml';
import path from 'node:path';

const configpath = pathresolve("./.env");

async function base(path,baseurl="https://ftc-api.firstinspires.org/v2.0/2026") {
    const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));
    const key = config.apiKey;
    const response = await fetch(baseurl+path, {
      method: 'GET',
      headers: {
        'Authorization': "Basic "+key,
      }
    });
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

const ftcApi = {
  base,
  getTeamEvents,
  getQualTeamSchedule,
  getPlayoffTeamSchedule
};

export default ftcApi;