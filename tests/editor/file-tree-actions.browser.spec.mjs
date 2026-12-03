import { expect, test } from "@playwright/test";

async function ready(page, local, query = "") {
  await page.goto(`/tests/file-trees/index.html?${local ? "local&" : ""}${query}`);
  const tree = page.getByRole(local ? "region" : "complementary", { name: local ? "本地文件列表" : "远程文件列表", exact: true });
  await expect(tree.getByRole("button", { name: local ? "local-root.txt" : "profile-a-root.txt", exact: true })).toBeVisible();
  return tree;
}
async function menu(page, tree, local, action, directory = false) {
  await tree.getByRole("button", { name: directory ? "branch" : local ? "local-root.txt" : "profile-a-root.txt", exact: true }).click({ button: "right" });
  await page.getByRole("menu", { name: local ? "本地文件操作" : "文件操作", exact: true }).getByRole("menuitem", { name: action, exact: true }).click();
}
async function details(alert, code) {
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText(code, { exact: true })).toBeHidden();
  await alert.locator("summary").focus(); await alert.locator("summary").press("Enter");
  await expect(alert.getByText(code, { exact: true })).toBeVisible();
}
async function actions(page) { return JSON.parse(await page.locator("html").getAttribute("data-file-actions") ?? "[]"); }

for (const action of ["新建文件", "新建文件夹", "重命名", "删除"]) test(`local ${action} failure preserves the dialog and reviewed diagnostics`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 760 });
  const tree = await ready(page, true, "actionError&theme=light&narrow");
  await menu(page, tree, true, action);
  const dialog = page.getByRole("dialog");
  if (action === "删除") {
    await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
    expect(await actions(page)).toHaveLength(0);
  } else await dialog.getByRole("textbox").fill("retained.txt");
  await dialog.getByRole("button", { name: action === "删除" ? "删除" : action === "重命名" ? "保存名称" : "创建", exact: true }).click();
  await details(dialog.getByRole("alert"), "sftp_error");
  if (action !== "删除") await expect(dialog.getByRole("textbox")).toHaveValue("retained.txt");
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeEnabled();
  if (action === "重命名") await dialog.screenshot({ path: testInfo.outputPath("local-rename-error.png"), animations: "disabled" });
});

test("local names cannot redirect a rename to another directory", async ({ page }) => {
  const tree = await ready(page, true);
  await menu(page, tree, true, "重命名");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("../escape.txt");
  await dialog.getByRole("button", { name: "保存名称", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("路径分隔符");
  expect(await actions(page)).toHaveLength(0);
  await expect(dialog.locator("summary")).toHaveCount(0);
});

test("local drag move failure stays visible and can be dismissed", async ({ page }) => {
  const tree = await ready(page, true, "actionError");
  await tree.getByRole("button", { name: "local-root.txt", exact: true }).dragTo(tree.getByRole("button", { name: "branch", exact: true }));
  const alert = tree.getByRole("alert");
  await expect(alert).toContainText("移动本机文件失败");
  await details(alert, "sftp_error");
  await alert.getByRole("button", { name: "关闭错误提示" }).click();
  await expect(alert).toHaveCount(0);
  await expect(tree).toContainText("local-root.txt");
});

test("local drag completion does not restore a directory the user left", async ({ page }) => {
  const tree = await ready(page, true, "holdMove");
  await tree.getByRole("button", { name: "local-root.txt", exact: true }).dragTo(tree.getByRole("button", { name: "branch", exact: true }));
  await expect(page.locator("html")).toHaveAttribute("data-pending-reads", /move/);
  const path = tree.getByRole("textbox", { name: "本地根路径", exact: true });
  await path.fill("/next"); await path.press("Enter");
  await expect(tree).toContainText("local-next.txt");
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent("fixture:release-tree", { detail: {} }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(path).toHaveValue("/next");
  await expect(tree).toContainText("local-next.txt");
});

test("remote drag failure shows reviewed diagnostics and preserves the file", async ({ page }) => {
  const tree = await ready(page, false, "actionError");
  const source = await tree.getByRole("button", { name: "profile-a-root.txt", exact: true }).boundingBox();
  const target = await tree.getByRole("button", { name: "branch", exact: true }).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(tree.getByRole("alert")).toContainText("移动服务器文件失败");
  await details(tree.getByRole("alert"), "sftp_error");
  await expect(tree).toContainText("profile-a-root.txt");
});

for (const action of ["新建文件", "新建文件夹", "重命名"]) test(`remote ${action} failure retains the inline draft`, async ({ page }) => {
  const tree = await ready(page, false, "actionError");
  await menu(page, tree, false, action, action !== "重命名");
  const field = tree.getByRole("textbox", { name: `${action}名称`, exact: true });
  await field.fill("retained.txt");
  await tree.getByRole("button", { name: "确定", exact: true }).click();
  await expect(field).toHaveValue("retained.txt");
  await details(tree.getByRole("alert"), "sftp_error");
  await expect(tree.getByRole("button", { name: "确定", exact: true })).toBeEnabled();
});

test("remote delete failure survives the subsequent directory refresh and timeout", async ({ page }) => {
  const tree = await ready(page, false, "actionError");
  await page.clock.install();
  await menu(page, tree, false, "删除");
  const dialog = page.getByRole("dialog", { name: "确认删除远程文件", exact: true });
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  expect(await actions(page)).toHaveLength(0);
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const alert = tree.getByRole("alert");
  await expect(alert).toContainText("删除服务器文件失败");
  await details(alert, "sftp_error");
  await page.clock.fastForward(6500);
  await expect(alert).toBeVisible();
  await expect(tree).toContainText("profile-a-root.txt");
  await expect(page.locator("[data-removed]")).toBeEmpty();
});

test("delete preview failure never opens a destructive confirmation", async ({ page }) => {
  const tree = await ready(page, false, "previewError");
  await menu(page, tree, false, "删除");
  await details(tree.getByRole("alert"), "sftp_error");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await actions(page)).toHaveLength(0);
});

test("file properties read failure offers a safe retry", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 760 });
  const tree = await ready(page, false, "infoError&theme=dark&narrow");
  await menu(page, tree, false, "属性");
  const dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  await details(dialog.getByRole("alert"), "sftp_error");
  await expect(dialog.getByRole("button", { name: "保存权限", exact: true })).toBeDisabled();
  await dialog.screenshot({ path: testInfo.outputPath("properties-read-error.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "重试读取属性", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "八进制权限", exact: true })).toHaveValue("644");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("permission save failure preserves the value and requires a fresh confirmation", async ({ page }) => {
  const tree = await ready(page, false, "permissionError");
  await menu(page, tree, false, "属性");
  const dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  const field = dialog.getByRole("textbox", { name: "八进制权限", exact: true });
  await expect(field).toHaveValue("644"); await field.fill("0750");
  await dialog.getByRole("button", { name: "保存权限", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "修改文件权限？", exact: true });
  await expect(confirm.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  expect(await actions(page)).toHaveLength(0);
  await confirm.getByRole("button", { name: "修改权限", exact: true }).click();
  await details(dialog.getByRole("alert"), "sftp_error");
  await expect(field).toHaveValue("0750");
  expect((await actions(page))[0].args.permissions).toBe(0o750);
  await dialog.getByRole("button", { name: "保存权限", exact: true }).click();
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  expect(await actions(page)).toHaveLength(1);
});

test("invalid or unavailable permissions never invoke mutation", async ({ page }) => {
  let tree = await ready(page, false);
  await menu(page, tree, false, "属性");
  let dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  const field = dialog.getByRole("textbox", { name: "八进制权限", exact: true });
  await expect(field).toHaveValue("644"); await field.fill("999");
  await dialog.getByRole("button", { name: "保存权限", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("八进制");
  expect(await actions(page)).toHaveLength(0);
  tree = await ready(page, false, "noPermissions");
  await menu(page, tree, false, "属性");
  dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  await expect(dialog).toContainText("未返回 POSIX 权限");
  await expect(dialog.getByRole("button", { name: "保存权限", exact: true })).toBeDisabled();
});

test("a property confirmation is cancelled when its connection changes", async ({ page }) => {
  const tree = await ready(page, false);
  await menu(page, tree, false, "属性");
  const dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  await expect(dialog.getByRole("textbox", { name: "八进制权限", exact: true })).toHaveValue("644");
  await dialog.getByRole("button", { name: "保存权限", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "修改文件权限？", exact: true })).toBeVisible();
  // Simulate an external session/connection update while the native modal is open.
  await page.getByRole("button", { name: "切换连接", exact: true }).evaluate(button => button.click());
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tree).toContainText("profile-b-root.txt");
  expect(await actions(page)).toHaveLength(0);
});

test("a previous permission save cannot close the next connection's property dialog", async ({ page }) => {
  const tree = await ready(page, false, "holdPermissions");
  await menu(page, tree, false, "属性");
  let dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  await expect(dialog.getByRole("textbox", { name: "八进制权限", exact: true })).toHaveValue("644");
  await dialog.getByRole("button", { name: "保存权限", exact: true }).click();
  await page.getByRole("dialog", { name: "修改文件权限？", exact: true }).getByRole("button", { name: "修改权限", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-pending-reads", /permissions/);
  await page.getByRole("button", { name: "切换连接", exact: true }).evaluate(button => button.click());
  await expect(tree.getByRole("button", { name: "profile-b-root.txt", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "profile-b-root.txt", exact: true }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件操作", exact: true }).getByRole("menuitem", { name: "属性", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "远程文件属性", exact: true });
  await expect(dialog).toContainText("profile-b-root.txt");
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent("fixture:release-tree", { detail: {} }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("profile-b-root.txt");
});
