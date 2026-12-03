import { expect, test } from "@playwright/test";

async function ready(page, query = "") {
  await page.addInitScript(() => { window.isTauri = true; });
  await page.goto(`/tests/transfers/index.html?nativeDrop&queue&transferFailure&${query}`);
  await expect(page.getByRole("listbox", { name: "服务器目录内容", exact: true }).getByRole("option").first()).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-native-measures", "1");
  // The native API installs four listeners asynchronously.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function drop(page, paths) {
  const box = await page.locator('[data-sftp-native-side="remote"]').boundingBox();
  await page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent("fixture:native-drop", { detail }));
  }, { position: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, paths });
}
async function release(page) {
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("fixture:release-measure"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

test("native drop positioning failure has a readable message and folded diagnostics", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 760 });
  await ready(page, "dropMeasureError&theme=light&color=%236b72c4");
  await drop(page);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法定位拖入文件的目标位置");
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText("file_drop_position_failed", { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText("file_drop_position_failed", { exact: true })).toBeVisible();
  expect(await page.locator("html").getAttribute("data-upload-calls")).toBeNull();
  await page.screenshot({ path: testInfo.outputPath("native-drop-error.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "切换深浅", exact: true }).click();
  await alert.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(alert.getByText("file_drop_position_failed", { exact: true })).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(alert.getByText("file_drop_position_failed", { exact: true })).toBeVisible();
  const workspace = page.getByRole("region", { name: "SFTP 双栏文件管理器", exact: true });
  expect(await workspace.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await workspace.screenshot({ path: testInfo.outputPath("native-drop-error-dark-wide.png"), animations: "disabled" });
});

test("native drop can be retried after a failed measurement", async ({ page }) => {
  await ready(page, "slowDropMeasure&slowDropError");
  await drop(page);
  await expect(page.locator("html")).toHaveAttribute("data-measure-pending", "true");
  await release(page);
  await expect(page.getByRole("alert")).toContainText("无法定位");
  await drop(page);
  await expect(page.locator("html")).toHaveAttribute("data-upload-calls", "1");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const change of ["directory", "profile", "inactive"]) for (const failed of [false, true]) {
  test(`pending native drop cannot affect a different ${change} after ${failed ? "failure" : "success"}`, async ({ page }) => {
    await ready(page, `slowDropMeasure&${failed ? "slowDropError" : ""}`);
    await drop(page);
    await expect(page.locator("html")).toHaveAttribute("data-measure-pending", "true");
    if (change === "directory") {
      await page.getByRole("listbox", { name: "服务器目录内容", exact: true }).getByRole("option", { name: /folder/ }).dblclick();
      await expect(page.getByRole("navigation", { name: "服务器目录路径", exact: true })).toContainText("folder");
    } else await page.getByRole("button", { name: change === "profile" ? "切换同路径连接" : "切换活动页", exact: true }).click();
    await release(page);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await page.locator("html").getAttribute("data-upload-calls")).toBeNull();
  });
}

for (const [paths, summary, code] of [
  [["/"], "不能上传文件系统根目录", "file_drop_root"],
  [["relative.txt"], "拖入的本机路径无效", "file_drop_invalid_path"],
  [["/local/fixture-secret-missing.bin"], "文件可能已移动或删除", "file_drop_missing"],
  [["/a/local-01.bin", "/b/local-01.bin"], "请分批上传", "file_drop_duplicate_name"],
]) test(`native upload validation preserves the useful ${code} guidance`, async ({ page }) => {
  await ready(page);
  await drop(page, paths);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(summary);
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText(code, { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText(code, { exact: true })).toBeVisible();
  expect(await page.locator("html").getAttribute("data-upload-calls")).toBeNull();
});
