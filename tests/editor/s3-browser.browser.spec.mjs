import { expect, test } from "@playwright/test";
const rows = page => page.locator(".s3-table__row");
async function start(page, query = "") {
  await page.goto(`/tests/s3-browser/index.html?${query}`);
  await rows(page).filter({ hasText: "bucket" }).dblclick();
  await expect(rows(page).filter({ hasText: "a-file.txt" })).toBeVisible();
}
async function release(page) {
  await page.evaluate(() => window.dispatchEvent(new Event("fixture:release-s3")));
  await expect(page.locator("html")).toHaveAttribute("data-s3-released", "true");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
test("slow S3 directory response cannot replace the most recently requested path", async ({ page }) => {
  await start(page);
  await rows(page).filter({ hasText: "slow" }).dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await rows(page).filter({ hasText: "fast" }).dblclick();
  await expect(page.getByRole("navigation", { name: "S3 路径" })).toContainText("fast");
  await release(page);
  await expect(page.getByRole("navigation", { name: "S3 路径" })).toContainText("fast");
  await expect(rows(page).filter({ hasText: "a-file.txt" })).toBeVisible();
});

test("cached S3 path supersedes a pending directory and clears loading", async ({ page }) => {
  await start(page);
  await rows(page).filter({ hasText: "slow" }).dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await page.getByRole("navigation", { name: "S3 路径" }).getByRole("button", { name: "bucket", exact: true }).click();
  await expect(page.getByRole("button", { name: "刷新", exact: true })).toBeEnabled();
  await release(page);
  await expect(rows(page).filter({ hasText: "fast" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "S3 路径" })).not.toContainText("slow");
});

test("returning to buckets discards pending S3 pagination and its continuation token", async ({ page }) => {
  await start(page);
  await rows(page).filter({ hasText: "paged" }).dblclick();
  await page.getByRole("button", { name: "加载更多", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await page.getByRole("navigation", { name: "S3 路径" }).getByRole("button", { name: "存储桶", exact: true }).click();
  await release(page);
  await expect(rows(page).filter({ hasText: "bucket" })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "上传", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新建文件夹", exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "S3 路径" })).not.toContainText("paged");
});

test("old S3 failure cannot replace a newer successful listing", async ({ page }) => {
  await start(page, "lateFailure");
  await rows(page).filter({ hasText: "slow" }).dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await rows(page).filter({ hasText: "fast" }).dblclick();
  await expect(page.getByRole("navigation", { name: "S3 路径" })).toContainText("fast");
  await release(page);
  await expect(page.locator(".s3-browser__error")).toHaveCount(0);
});

for (const delayBuckets of [false, true]) test(`S3 profile switch rejects old ${delayBuckets ? "bucket" : "object"} results`, async ({ page }) => {
  if (delayBuckets) await page.goto("/tests/s3-browser/index.html?delayBuckets");
  else { await start(page); await rows(page).filter({ hasText: "slow" }).dblclick(); }
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await rows(page).filter({ hasText: "bucket" }).dblclick();
  await expect(rows(page).filter({ hasText: "b-file.txt" })).toBeVisible();
  await release(page);
  await expect(rows(page).filter({ hasText: "b-file.txt" })).toBeVisible();
  await expect(rows(page).filter({ hasText: "a-file.txt" })).toHaveCount(0);
});

for (const theme of ["light", "dark"]) test(`S3 file chooser errors are readable, folded and fit narrow layout (${theme})`, async ({ page }, testInfo) => {
  await start(page, `theme=${theme}&color=%236b72c4`);
  await page.setViewportSize({ width: 490, height: 760 });
  await page.getByRole("button", { name: "上传", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法打开上传文件选择窗口");
  await expect(alert.locator("code")).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.locator("code")).toHaveText("file_picker_failed");
  await expect(page.getByText(/fixture-secret|synthetic private/)).toHaveCount(0);
  await rows(page).filter({ hasText: "a-file.txt" }).dblclick();
  await expect(alert).toContainText("无法打开下载保存窗口");
  await expect(alert.locator("code")).toBeHidden();
  expect(await page.locator(".s3-browser").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.locator(".s3-browser").screenshot({ path: testInfo.outputPath(`s3-browser-${theme}.png`), animations: "disabled" });
});

test("current S3 listing failure hides raw error and allows another path", async ({ page }) => {
  await start(page, "lateFailure");
  await rows(page).filter({ hasText: "slow" }).dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await release(page);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("读取对象失败。");
  await expect(alert.locator("code")).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.locator("code")).toHaveText("s3_error");
  await expect(page.getByText(/fixture-secret|synthetic private/)).toHaveCount(0);
  await rows(page).filter({ hasText: "fast" }).dblclick();
  await expect(alert).toHaveCount(0);
});

for (const upload of [false, true]) test(`finishing S3 ${upload ? "upload" : "download"} does not navigate away from a newer directory`, async ({ page }) => {
  await start(page, "pendingTransfer");
  if (upload) await page.getByRole("button", { name: "上传", exact: true }).click();
  else await rows(page).filter({ hasText: "a-file.txt" }).dblclick();
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await rows(page).filter({ hasText: "fast" }).dblclick();
  await expect(page.getByRole("navigation", { name: "S3 路径" })).toContainText("fast");
  await release(page);
  await expect(page.getByRole("navigation", { name: "S3 路径" })).toContainText("fast");
});

test("focusing S3 with unchanged configuration preserves its open directory", async ({ page }) => {
  await start(page, "profileRefresh");
  await rows(page).filter({ hasText: "fast" }).dblclick();
  const path = page.getByRole("navigation", { name: "S3 路径" });
  await expect(path).toContainText("fast");
  const bucketReads = await page.locator("html").getAttribute("data-s3-bucket-reads");
  const objectReads = await page.locator("html").getAttribute("data-s3-object-reads");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("html")).toHaveAttribute("data-s3-profile-reads", "2");
  await expect(page.getByRole("button", { name: "刷新配置", exact: true })).toBeEnabled();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(path).toContainText("fast");
  await expect(page.locator("html")).toHaveAttribute("data-s3-bucket-reads", bucketReads);
  await expect(page.locator("html")).toHaveAttribute("data-s3-object-reads", objectReads);
});

test("older S3 profile snapshot cannot overwrite a newer reload", async ({ page }) => {
  await start(page, "profileRefresh&profileReloadRace");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".workspace-toolbar__identity strong")).toHaveText("S3 a refreshed");
  await release(page);
  await expect(page.locator(".workspace-toolbar__identity strong")).toHaveText("S3 a refreshed");
});

test("late S3 profile reload cannot resurrect a deleted record", async ({ page }) => {
  await start(page, "profileRefresh&profileReloadRace");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("html")).toHaveAttribute("data-s3-pending", "true");
  await page.getByRole("button", { name: "删除合成配置", exact: true }).click();
  await expect(page.getByLabel("配置数量")).toHaveText("1");
  await release(page);
  await expect(page.getByLabel("配置数量")).toHaveText("1");
  await expect(page.locator(".workspace-toolbar__identity strong")).toHaveText("S3 b");
});
