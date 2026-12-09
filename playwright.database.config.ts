import {defineConfig} from "@playwright/test";
import {existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export default defineConfig({testDir:"./tests/database",testMatch:"*.browser.spec.mjs",outputDir:join(tmpdir(),"dssh-database-playwright"),workers:1,timeout:30000,reporter:"list",
  use:{baseURL:"http://127.0.0.1:1539",viewport:{width:1280,height:800},launchOptions:existsSync(chrome)?{executablePath:chrome}:{},screenshot:"only-on-failure",trace:"retain-on-failure"},
  webServer:{command:"pnpm exec vite --mode editor-qa --host 127.0.0.1 --port 1539 --strictPort",url:"http://127.0.0.1:1539/tests/database/index.html",reuseExistingServer:!process.env.CI},
});
