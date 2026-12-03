import { expect, test } from "@playwright/test";

async function openWorkspace(page, extra = "") {
  await page.goto(`/tests/sidebar/index.html?reset&artifactoryQA${extra}`);
  await page.getByRole("button", { name: "Artifactory", exact: true }).click();
  const workspace = page.getByRole("region", { name: "Artifactory 工作台" });
  await workspace.getByRole("button", { name: /构件库 A.*a.example.test/ }).click();
  await workspace.getByRole("button", { name: /repo-a/ }).click();
  await expect(workspace.getByRole("option", { name: "a.txt 文件" })).toBeVisible();
  await workspace.getByRole("button", { name: /构件库 A.*a.example.test/ }).click();
  await expect(workspace.getByRole("option", { name: "a.txt 文件" })).toBeVisible();
  return workspace;
}

test("Artifactory flat toolbar and profile editor fit narrow layout and retain failed input", async ({ page }, testInfo) => {
  const workspace = await openWorkspace(page, "&theme=light");
  const toolbar = workspace.getByRole("group", { name: "Artifactory 浏览器操作" });
  await expect(toolbar.getByRole("button", { name: "下载所选项目" })).toHaveCount(0);
  await workspace.getByRole("option", { name: "a.txt 文件" }).click();
  await expect(toolbar.getByRole("button", { name: "下载所选项目" })).toBeVisible();
  await workspace.screenshot({ path: testInfo.outputPath("artifactory-wide-light.png"), animations: "disabled" });
  await page.getByRole("button", { name: "添加 Artifactory 连接", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "添加 Artifactory 连接", exact: true });
  await expect(dialog.getByLabel("连接名称")).toBeFocused();
  await page.setViewportSize({ width: 490, height: 760 });
  await dialog.getByLabel("连接名称").fill("合成连接");
  await dialog.getByLabel("JFrog Platform URL").fill("https://fixture.example.test");
  await dialog.getByLabel("Access Token", { exact: true }).fill("synthetic-token");
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("无法写入连接配置");
  await expect(dialog.getByText("storage_error", { exact: true })).toBeHidden();
  await dialog.locator("summary").click();
  await expect(dialog.getByText("storage_error", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("连接名称")).toHaveValue("合成连接");
  await expect(dialog.getByLabel("Access Token", { exact: true })).toHaveValue("synthetic-token");
  await expect(page.getByText("synthetic internal fixture-secret", { exact: true })).toHaveCount(0);
  expect(await dialog.locator(".app-dialog__body").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("artifactory-profile-narrow.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(workspace.getByRole("button", { name: "添加 Artifactory 连接", exact: true })).toBeFocused();
});

test("Artifactory handles file chooser failures and ignores stale refresh after profile switch", async ({ page }, testInfo) => {
  const workspace = await openWorkspace(page, "&staleRefresh&theme=dark&color=%236b72c4");
  const toolbar = workspace.getByRole("group", { name: "Artifactory 浏览器操作" });
  await toolbar.getByRole("button", { name: "上传文件", exact: true }).click();
  await expect(workspace.getByRole("alert")).toContainText("无法打开上传文件选择窗口");
  await workspace.getByRole("option", { name: "a.txt 文件" }).click();
  await toolbar.getByRole("button", { name: "下载所选项目", exact: true }).click();
  await expect(workspace.getByRole("alert")).toContainText("无法打开下载保存窗口");
  await expect(workspace.getByText("file_picker_failed", { exact: true })).toBeHidden();
  await workspace.getByRole("alert").locator("summary").click();
  await expect(workspace.getByText("file_picker_failed", { exact: true })).toBeVisible();
  await toolbar.getByRole("button", { name: "刷新目录", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-artifactory-refresh-pending", "true");
  await workspace.getByRole("button", { name: /构件库 B.*b.example.test/ }).click();
  await workspace.getByRole("button", { name: /repo-b/ }).click();
  await expect(workspace.getByRole("option", { name: "b.txt 文件" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("fixture:release-artifactory-refresh")));
  await expect(page.locator("html")).toHaveAttribute("data-artifactory-refresh-released", "true");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(workspace.getByRole("option", { name: "b.txt 文件" })).toBeVisible();
  await expect(workspace.getByText("stale-a.txt", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /^收起侧边栏详情/ }).click();
  await page.setViewportSize({ width: 490, height: 760 });
  expect(await workspace.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await workspace.screenshot({ path: testInfo.outputPath("artifactory-narrow-dark.png"), animations: "disabled" });
  await expect(page.locator("#fixture-error")).toHaveCount(0);
});

test("editing Artifactory keeps unchanged token and updates the saved profile", async ({ page }, testInfo) => {
  const workspace = await openWorkspace(page, "&artifactorySaveSuccess&theme=dark&color=%236b72c4");
  await workspace.getByRole("button", { name: "编辑 构件库 A", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑 Artifactory 连接", exact: true });
  await expect(dialog.getByLabel("Access Token", { exact: true })).toHaveValue("");
  await dialog.getByLabel("连接名称").fill("更名构件库");
  await dialog.screenshot({ path: testInfo.outputPath("artifactory-profile-dark.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(workspace.getByRole("button", { name: /更名构件库.*a.example.test/ })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-artifactory-kept-token", "true");
  await expect(page.locator("#fixture-error")).toHaveCount(0);
});
