import path from 'node:path';
import fs from 'node:fs';
import YAML from 'yaml';

const configpath = path.resolve('./.env');
const config = YAML.parse(fs.readFileSync(configpath, 'utf8'));
const debug = config.debug || false;


function log(level="info", content) {
    const validLevels = ['log', 'info', 'warn', 'error']; 
    const message = ` ${new Date().toISOString()} ${level} ${content}`;
    if (debug) {
        console[level](message);
    } else if (level === 'error') {
        console.error(message);
    }

}

export default log;
