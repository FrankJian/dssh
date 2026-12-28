import { expect, test } from "@playwright/test";

for (const [theme, width] of [["light", 1280], ["dark", 480]]) {
  test(`${theme} tool loading failure preserves navigation and draft and can retry`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto(`/tests/tool-loading/index.html?theme=${theme}`);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("工具暂时无法打开");
    await expect(alert.locator("code")).toBeHidden();
    await alert.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(alert.locator("code")).toHaveText("tool_render_failed");
    await expect(page.getByText("Importing a module script failed.", { exact: true })).toHaveCount(0);
    await page.getByLabel("保留的草稿").fill("仍然保留");
    await page.getByRole("button", { name: "其他工具", exact: true }).click();
    await expect(page.getByText("其他工具仍可使用")).toBeVisible();
    await page.getByRole("button", { name: "主页面" }).click();
    await expect(page.getByText("主导航仍可使用")).toBeVisible();
    await page.getByRole("button", { name: "故障工具", exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("failed.png") });
    await page.getByRole("button", { name: "重试加载工具" }).click();
    await expect(page.getByLabel("JSON 输入", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("保留的草稿")).toHaveValue("仍然保留");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath("recovered.png") });
  });
}

test("page crash hides raw error and offers folded diagnostic and recovery", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 440, height: 720 });
  await page.goto("/tests/tool-loading/index.html?crash&theme=dark");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("页面未能正常显示");
  await expect(alert.locator("code")).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.locator("code")).toHaveText("page_render_failed");
  await expect(page.getByText(/fixture-secret|internal\/path/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重新加载", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "关闭窗口", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("page-crash-dark.png") });
});

test("tool explanations expand with keyboard and fit narrow workspace", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/sidebar/index.html?reset&theme=light");
  await page.getByRole("button", { name: "工具箱", exact: true }).click();
  await page.getByRole("button", { name: "JSON ↔ YAML", exact: true }).click();
  const note = page.locator(".tools-workspace__page:not([hidden]) .tool-form__note");
  await expect(note.locator("p")).toBeHidden();
  await note.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(note.locator("p")).toHaveText("YAML 注释在转换时会丢弃。");
  await page.getByRole("button", { name: "Linux 命令速查", exact: true }).click();
  await page.getByRole("button", { name: /^收起侧边栏详情/ }).click();
  await page.setViewportSize({ width: 490, height: 760 });
  await note.locator("summary").click();
  await expect(note.locator("p")).toBeVisible();
  const workspace = page.getByRole("region", { name: "工具箱", exact: true });
  expect(await workspace.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const commandNames = page.getByRole("navigation", { name: "Linux 命令列表" }).locator("code");
  expect(await commandNames.evaluateAll(nodes => nodes.every(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth + 1;
  }))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("tool-note-narrow.png") });
});
