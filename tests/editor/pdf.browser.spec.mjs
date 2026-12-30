import { test, expect } from "@playwright/test";

test("PDF file opens as a read-only paged document, fits, reloads and closes", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium", "Generate a two-page test PDF using Chromium printing");
  await page.setContent('<style>@page{size:480px 580px;margin:32px}body{font:18px sans-serif}</style><h1>PDF 预览</h1><p>Duo SSH · 第一页</p><h1 style="break-before:page">Second page</h1>');
  const bytes = await page.pdf({ preferCSSPageSize: true });
  await page.goto("/tests/editor/workbench.html?local");
  await expect(page.getByRole("treeitem").filter({ hasText: "a2.ts" })).toBeVisible({ timeout: 15000 });
  await page.evaluate(data => {
    const f = window.workbenchFixture;
    f.nativeSelection.path = "/root/manual.PDF";
    f.pdfFiles.set(f.nativeSelection.path, new Uint8Array(data).buffer);
  }, [...bytes]);
  await page.getByRole("toolbar", { name: "编辑器工具栏" }).getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("menuitem", { name: "打开文件", exact: true }).click();
  const preview = page.getByRole("region", { name: "PDF 预览" });
  const first = preview.getByRole("img", { name: "PDF 第 1 页" });
  await expect(first).toBeVisible({ timeout: 12000 });
  await expect(page.locator(".editor-statusbar")).toHaveText("PDF · 只读");
  expect(await page.evaluate(() => window.workbenchFixture.nativeSelection.commands)).toContain("editor_read_pdf");
  const initial = await first.boundingBox();
  await expect(preview.getByRole("button", { name: "上一页" })).toBeDisabled();
  await expect(page.locator('.editor-group button[aria-label="保存当前文件"]')).toBeDisabled();
  expect(await page.evaluate(() => window.workbenchFixture.handle.save())).toBe(false);
  await page.evaluate(() => window.workbenchFixture.handle.open("/root/manual.PDF"));
  await expect(page.getByRole("tab", { name: /manual.PDF/ })).toHaveCount(1);
  await preview.getByRole("button", { name: "下一页" }).click();
  await expect(preview.getByRole("img", { name: "PDF 第 2 页" })).toBeVisible();
  await expect(preview.getByRole("button", { name: "下一页" })).toBeDisabled();
  const input = preview.getByLabel("PDF 页码");
  await input.fill("1");
  await input.press("Enter");
  await expect(first).toBeVisible();
  await preview.getByRole("button", { name: "放大 PDF" }).click();
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(initial.width);
  await preview.getByRole("button", { name: "适应宽度" }).click();
  await expect.poll(async () => (await first.boundingBox())?.width).toBe(initial.width);
  await preview.getByRole("button", { name: "重新加载 PDF" }).click();
  await expect(first).toBeVisible();
  const snapshot = await page.evaluate(() => window.workbenchFixture.handle.snapshot());
  expect(snapshot.layout.documents).toEqual(["/root/manual.PDF"]);
  await page.evaluate(state => window.workbenchFixture.restart(state), snapshot);
  await expect.poll(() => page.evaluate(() => window.workbenchFixture.ready.at(-1))).toBe(true);
  await expect(first).toBeVisible();
  await page.evaluate(() => window.workbenchFixture.lock(true));
  await expect(preview).toHaveCount(0);
  await page.evaluate(() => window.workbenchFixture.lock(false));
  await expect(first).toBeVisible();
  for (const [width, theme] of [[1280, "light"], [560, "dark"]]) {
    await page.setViewportSize({ width, height: 760 });
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await expect.poll(() => preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.querySelector("canvas")?.clientWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("pdf-" + theme + ".png") });
  }
  await page.getByRole("button", { name: "关闭 manual.PDF", exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(await page.evaluate(() => window.workbenchFixture.writes)).toEqual([]);
});

test("invalid remote PDF stays out of the text editor and can retry", async ({ page }) => {
  await page.goto("/tests/editor/workbench.html");
  await expect(page.getByRole("treeitem").filter({ hasText: "a2.ts" })).toBeVisible({ timeout: 15000 });
  await page.evaluate(async () => {
    const f = window.workbenchFixture;
    f.provider.pdf = async () => new TextEncoder().encode("%PDF-broken");
    await f.handle.open("/root/broken.pdf");
  });
  await expect(page.getByRole("alert")).toContainText("无法预览 PDF", { timeout: 12000 });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("无法预览 PDF");
  await expect(page.locator(".monaco-editor")).toHaveCount(0);
  await page.evaluate(() => window.workbenchFixture.lock(true));
  await expect(page.getByText("PDF 预览已暂停")).toBeVisible();
});
