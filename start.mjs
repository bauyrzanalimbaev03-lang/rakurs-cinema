import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Local connection settings stay outside Git; hosting can supply environment variables.
const envFile=fileURLToPath(new URL('.env',import.meta.url));
if(existsSync(envFile))process.loadEnvFile(envFile);
await import('./server.mjs');
