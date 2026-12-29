// Run after pnpm build. Exercise the production entry with local IPC doubles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { preview } from "vite";

test("Windows main window waits for lock status or a recoverable error", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const scenario of ["locked", "unlocked", "retry", "slow", "entry"]) {
    const locked = scenario === "locked";
    const width = locked ? 960 : scenario === "retry" ? 700 : 1440;
    const page = await browser.newPage({
      viewport: { width, height: locked ? 640 : 900 },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      reducedMotion: locked ? "reduce" : "no-preference",
      colorScheme: locked || scenario === "retry" ? "dark" : "light",
    });
    await page.addInitScript(scenario => {
      localStorage.setItem("dssh.app.paletteColor", "#6b72c4");
      window.isTauri = true;
      window.signals = [];
      let reads = 0;
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command, args) => {
          if (command === "get_app_lock_status") {
            const locked = scenario === "locked";
            const status = { locked, settings: { enabled: locked, autoLockEnabled: false, timeoutMinutes: 5, hasPassword: locked } };
            if (++reads > 1) return status;
            return new Promise((resolve, reject) => {
              window.finishRead = () => scenario === "retry" ? reject(new Error("fixture")) : resolve(status);
            });
          }
          if (command === "plugin:event|emit" && args.event === "main-window-ready") {
            window.signals.push(document.querySelector(".app-lock-screen[open]") ? "locked"
              : document.querySelector(".app-root") ? "unlocked"
              : document.querySelector(".startup-spinner") ? scenario : "retry");
          }
          if (command === "plugin:event|listen") return 1;
          if (command === "plugin:window|is_maximized") return false;
          return [];
        },
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    }, scenario);
    if (scenario === "entry") {
      await page.route("**/assets/index-*.js", async route => {
        await page.waitForFunction(() => window.signals.length > 0, null, { timeout: 3000 });
        await route.continue();
      }, { times: 1 });
    }
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForFunction(() => !!window.finishRead);
    assert.equal(await page.locator(".app-root").count(), 0);
    const spinner = page.locator(".startup-spinner");
    assert.equal(await spinner.evaluate(node => getComputedStyle(node).animationName), locked ? "none" : "ui-spin");
    if (scenario === "slow" || scenario === "entry") {
      await page.waitForFunction(() => window.signals.length > 0, null, { timeout: 3000 });
      assert.equal(await spinner.isVisible(), true);
    } else {
      assert.deepEqual(await page.evaluate(() => window.signals), []);
    }
    await page.evaluate(() => window.finishRead());
    await page.waitForFunction(() => window.signals.length > 0, null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.signals), [scenario]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (locked) await page.locator(".app-lock-screen input:focus").waitFor();
    if (scenario === "retry") {
      await page.getByRole("button", { name: "重试" }).press("Enter");
      await page.locator(".app-root").waitFor();
    }
    if (!locked) {
      const delayed = scenario === "slow" || scenario === "retry";
      const gate = Promise.withResolvers();
      if (delayed) {
        await page.emulateMedia({ reducedMotion: scenario === "retry" ? "reduce" : "no-preference" });
        await page.route("**/assets/SessionManager-*.js", async route => {
          await gate.promise;
          await route.continue();
        });
      }
      await page.getByText("打开连接管理", { exact: true }).first().click();
      if (delayed) {
        try {
          const loading = page.getByRole("status", { name: "正在加载连接管理" });
          await loading.waitFor({ timeout: 3000 });
          assert.equal(await loading.innerText(), "");
          await page.waitForFunction(() => {
            const el = document.querySelector(".workspace-loading");
            return el && getComputedStyle(el, "::before").opacity === "1";
          }, null, { timeout: 2000 });
          if (process.env.LOADING_SCREENSHOTS) await page.screenshot({ path: `${process.env.LOADING_SCREENSHOTS}/loading-${scenario}.png` });
          const motion = await loading.evaluate(el => getComputedStyle(el, "::before").animationName);
          assert.equal(motion.includes("ui-spin"), scenario === "slow");
        } finally {
          gate.resolve();
        }
      }
      await page.locator(".session-manager").first().waitFor({ timeout: 4000 });
      assert.equal(await page.locator(".workspace-loading").count(), 0);
    }
    assert.equal(await spinner.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.signals), [scenario]);
    await page.close();
  }
});
