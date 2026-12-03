import { expect, test } from "@playwright/test";

test("background browser avoids layout reads during foreground output mutations", async ({ page }, testInfo) => {
  await page.goto("/tests/browser-workspace/index.html");
  await expect(page.locator('[data-browser-id="front"] button[aria-label="刷新"]')).toBeEnabled();
  await expect.poll(async () => {
    const metrics = await page.evaluate(() => window.browserFixtureMetrics.snapshot());
    return metrics.resizes.some(item => item.id === "front" && item.visible) && metrics.resizes.some(item => item.id === "back" && !item.visible);
  }).toBe(true);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => window.browserFixtureMetrics.reset());
  await page.evaluate(async () => {
    const output = document.getElementById("fixture-output");
    for (let i = 0; i < 24; i++) {
      output.replaceChildren(document.createTextNode(`synthetic terminal output ${i}`));
      await new Promise(requestAnimationFrame);
    }
    await new Promise(requestAnimationFrame);
  });
  const metrics = await page.evaluate(() => window.browserFixtureMetrics.snapshot());
  await testInfo.attach("layout-reads", { body: JSON.stringify(metrics), contentType: "application/json" });
  expect(metrics.reads.back ?? 0).toBe(0);
  await page.getByRole("button", { name: "切换页面", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.browserFixtureMetrics.snapshot())).resizes.some(item => item.id === "back" && item.visible)).toBe(true);
  await page.evaluate(() => {
    document.documentElement.dataset.fixtureOutput = "running";
    void (async () => {
      for (let i = 0; i < 90; i++) {
        document.getElementById("fixture-output").replaceChildren(document.createTextNode(`continuous output ${i}`));
        await new Promise(requestAnimationFrame);
      }
      document.documentElement.dataset.fixtureOutput = "finished";
    })();
  });
  await page.getByRole("button", { name: "打开对话框", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.browserFixtureMetrics.snapshot())).resizes.at(-1)?.visible).toBe(false);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-output", "running");
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.browserFixtureMetrics.snapshot())).resizes.at(-1)?.visible).toBe(true);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-output", "finished");
});

for (const theme of ["light", "dark"]) {
  test(`browser navigation errors keep address and folded diagnostics in narrow layout (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 340, height: 720 });
    await page.goto(`/tests/browser-workspace/index.html?failure&theme=${theme}&color=%236b72c4`);
    const browser = page.locator('[data-browser-id="front"]');
    const input = browser.getByRole("textbox", { name: "网页地址" });
    await input.fill("https://other.example.test/path");
    await input.press("Enter");
    const alert = browser.getByRole("alert");
    await expect(alert).toContainText("无法打开网页，请检查地址与网络后重试。");
    await expect(alert.locator("code")).toBeHidden();
    await alert.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(alert.locator("code")).toHaveText("browser_navigation");
    await expect(page.getByText(/fixture-secret|synthetic private/)).toHaveCount(0);
    await expect(input).toHaveValue("https://other.example.test/path");
    expect(await browser.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await browser.screenshot({ path: testInfo.outputPath(`browser-error-${theme}.png`), animations: "disabled" });
    await alert.getByRole("button", { name: "关闭浏览器提示" }).click();
    await expect(input).toBeFocused();
    await browser.getByRole("button", { name: "移至独立窗口" }).click();
    await expect(alert).toContainText("无法移动网页，请稍后重试。");
    await expect(alert.locator("code")).toBeHidden();
  });
}
