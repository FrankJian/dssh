import base from "./playwright.editor.config";

/** WebKit covers the pointer path used by macOS webviews; native OS QA remains separate. */
export default {
  ...base,
  testMatch: "workspace-tabs.browser.spec.mjs",
  use: { ...base.use, launchOptions: {} },
  projects: [
    { name: "chromium", use: { browserName: "chromium" as const } },
    { name: "webkit", grepInvert: /visual matrix/, use: { browserName: "webkit" as const } },
  ],
};
