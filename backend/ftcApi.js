import fs from 'node:fs';
import YAML from 'yaml';
import path from 'node:path';

const configpath = path.resolve('./.env');

async function base(path,baseurl="https://ftc-api.firstinspires.org/v2.0") {
    const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));
    const key = config.apiKey;
    const response = await fetch(baseurl+path, {
      method: 'GET',
      headers: {
        'Authorization': key,
      }
    });
    return response;
}
async function getTeamEvents(teamnumber) {  
  base("/v2.0/2026/events");
}


const ftcApi = {
  base,
  getTeamEvents
};

export default ftcApi;