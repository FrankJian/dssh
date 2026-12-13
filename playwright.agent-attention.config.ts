import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export default defineConfig({ testDir: "./tests/agent-attention", testMatch: "*.browser.spec.mjs", outputDir: join(tmpdir(), "dssh-agent-attention-playwright"), workers: 1, timeout: 30000, reporter: "list",
  use: { baseURL: "http://127.0.0.1:1541", viewport: { width: 1100, height: 720 }, launchOptions: existsSync(chrome) ? { executablePath: chrome } : {}, screenshot: "only-on-failure" },
  webServer: { command: "pnpm exec vite --mode attention-qa --host 127.0.0.1 --port 1541 --strictPort", url: "http://127.0.0.1:1541/tests/agent-attention/index.html", reuseExistingServer: !process.env.CI },
});
