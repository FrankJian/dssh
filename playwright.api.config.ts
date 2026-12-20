import {defineConfig} from '@playwright/test';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export default defineConfig({
 testDir:'./tests/api',testMatch:'*.spec.mjs',workers:1,
 use:{baseURL:'http://127.0.0.1:1447',launchOptions:existsSync(chrome)?{executablePath:chrome}:{},viewport:{width:1200,height:900}},
 webServer:{command:'pnpm exec vite --mode api-qa --host 127.0.0.1 --port 1447',url:'http://127.0.0.1:1447/tests/api/index.html'},
 outputDir:join(tmpdir(),'dssh-api-playwright'),
});
