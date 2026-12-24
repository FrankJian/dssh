import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const webkit = process.env.TERMINAL_WEBKIT === "1";
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const baseURL = "http://127.0.0.1:1539";
export default defineConfig({
  testDir: "./tests/terminal",
  outputDir: join(tmpdir(), "dssh-terminal-playwright"),
  use: {
    baseURL,
    browserName: webkit ? "webkit" : "chromium",
    launchOptions: !webkit && existsSync(chrome) ? { executablePath: chrome } : {},
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 1539 --strictPort --bypass-lock",
    url: baseURL,
  },
});
