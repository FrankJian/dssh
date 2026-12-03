import { expect, test } from "@playwright/test";

async function ready(page, query = "") {
  await page.goto(`/tests/file-trees/index.html?${query}`);
  const tree = page.getByRole("complementary", { name: "远程文件列表", exact: true });
  await expect(tree.getByRole("button", { name: "profile-a-root.txt", exact: true })).toBeVisible();
  return tree;
}
async function pending(page, count) {
  await expect.poll(async () => JSON.parse(await page.locator("html").getAttribute("data-pending-reads") ?? "[]").length).toBe(count);
}
async function release(page, failed = false, index = 0) {
  await page.evaluate(async detail => {
    window.dispatchEvent(new CustomEvent("fixture:release-tree", { detail }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { failed, index });
}
async function startMutation(page, tree, kind, name = "old-a.txt") {
  if (kind === "move") {
    const source = await tree.getByRole("button", { name: "profile-a-root.txt", exact: true }).boundingBox();
    const target = await tree.getByRole("button", { name: "branch", exact: true }).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down(); await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 }); await page.mouse.up();
    return;
  }
  if (kind === "rename") {
    await tree.getByRole("button", { name: "profile-a-root.txt", exact: true }).click({ button: "right" });
    await page.getByRole("menu", { name: "文件操作", exact: true }).getByRole("menuitem", { name: "重命名", exact: true }).click();
  } else await tree.getByRole("button", { name: kind === "file" ? "新建文件" : "新建文件夹", exact: true }).click();
  await tree.getByRole("textbox", { name: kind === "rename" ? "重命名名称" : kind === "file" ? "新建文件名称" : "新建文件夹名称", exact: true }).fill(name);
  await tree.getByRole("button", { name: "确定", exact: true }).click();
}
async function requestDelete(page, tree, filename = "profile-a-root.txt") {
  await tree.getByRole("button", { name: filename, exact: true }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件操作", exact: true }).getByRole("menuitem", { name: "删除", exact: true }).click();
}
async function confirmDelete(page) {
  const dialog = page.getByRole("dialog", { name: "确认删除远程文件", exact: true });
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
}

for (const kind of ["file", "directory", "rename", "move"]) for (const failed of [false, true]) {
  test(`old ${kind} ${failed ? "error" : "result"} cannot affect a new connection's pending draft`, async ({ page }) => {
    const tree = await ready(page, "holdMutation");
    await startMutation(page, tree, kind); await pending(page, 1);
    await page.getByRole("button", { name: "切换连接", exact: true }).click();
    await expect(tree).toContainText("profile-b-root.txt");
    await startMutation(page, tree, "file", "new-b.txt"); await pending(page, 2);
    await release(page, failed);
    const field = tree.getByRole("textbox", { name: "新建文件名称", exact: true });
    await expect(field).toHaveValue("new-b.txt"); await expect(field).toBeDisabled();
    await expect(tree.getByRole("alert")).toHaveCount(0);
    await expect(page.locator("header output").first()).toBeEmpty();
    expect(await page.locator("html").getAttribute("data-rename-callbacks")).toBeNull();
    await release(page);
    await expect(page.locator("header output").first()).toHaveText("/root/new-b.txt");
    await expect(field).toHaveCount(0);
  });
}

for (const failed of [false, true]) test(`root navigation invalidates an old create ${failed ? "error" : "result"} before the new listing arrives`, async ({ page }) => {
  const tree = await ready(page, "holdMutation&holdRoot");
  await startMutation(page, tree, "file"); await pending(page, 1);
  const path = tree.getByRole("textbox", { name: "文件列表根目录", exact: true });
  await path.fill("/slow"); await path.press("Enter"); await pending(page, 2);
  await release(page, failed);
  await expect(path).toHaveValue("/slow");
  await expect(tree.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("header output").first()).toBeEmpty();
  await release(page);
  await expect(tree).toContainText("profile-a-slow.txt");
  await expect(path).toHaveValue("/slow");
  const reads = JSON.parse(await page.locator("html").getAttribute("data-tree-reads"));
  expect(reads.map(read => read.path)).toEqual(["/root", "/slow"]);
});

for (const failed of [false, true]) test(`old delete preview ${failed ? "errors" : "results"} do not open a dialog or release a new request`, async ({ page }) => {
  const tree = await ready(page, "holdPreview");
  await requestDelete(page, tree); await pending(page, 1);
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await expect(tree).toContainText("profile-b-root.txt");
  await requestDelete(page, tree, "profile-b-root.txt"); await pending(page, 2);
  await release(page, failed);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tree.getByRole("alert")).toHaveCount(0);
  await expect(tree.getByRole("button", { name: "新建文件", exact: true, includeHidden: true })).toBeDisabled();
  await release(page);
  await expect(page.getByRole("dialog", { name: "确认删除远程文件", exact: true })).toContainText("profile-b-root.txt");
});

for (const failed of [false, true]) test(`old deletion ${failed ? "error" : "result"} does not continue the batch or modify the new connection`, async ({ page }) => {
  const tree = await ready(page, "holdDelete&holdMutation&extraFiles");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  for (const name of ["profile-a-root.txt", "extra.txt"]) await tree.getByRole("button", { name, exact: true }).click({ modifiers: [modifier] });
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "删除", exact: true }).click();
  await confirmDelete(page); await pending(page, 1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await expect(tree).toContainText("profile-b-root.txt");
  await startMutation(page, tree, "file", "new-b.txt"); await pending(page, 2);
  await release(page, failed);
  await expect(tree.getByRole("textbox", { name: "新建文件名称", exact: true })).toBeDisabled();
  await expect(tree.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("[data-removed]")).toBeEmpty();
  const actions = JSON.parse(await page.locator("html").getAttribute("data-file-actions"));
  expect(actions.filter(action => action.command === "sftp_delete_recursive")).toHaveLength(1);
  await release(page);
});

test("an unmounted file creation does not reopen an editor", async ({ page }) => {
  const tree = await ready(page, "holdMutation");
  await startMutation(page, tree, "file"); await pending(page, 1);
  await page.getByRole("button", { name: "切换挂载", exact: true }).click();
  await release(page);
  await expect(page.locator("header output").first()).toBeEmpty();
  await expect(tree).toHaveCount(0);
});

test("deletion is cancellable after confirmation and stops subsequent selected items", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 720 });
  const tree = await ready(page, "holdDelete&extraFiles&narrow&theme=dark");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  for (const name of ["profile-a-root.txt", "extra.txt"]) await tree.getByRole("button", { name, exact: true }).click({ modifiers: [modifier] });
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "删除", exact: true }).click();
  await confirmDelete(page); await pending(page, 1);
  const progress = page.getByRole("region", { name: "正在删除", exact: true });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(progress.getByRole("button", { name: "取消删除", exact: true })).toBeVisible();
  await tree.screenshot({ path: testInfo.outputPath("delete-progress-dark-narrow.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await tree.evaluate(element => { element.parentElement.style.width = "380px"; document.documentElement.dataset.theme = "light"; });
  await tree.screenshot({ path: testInfo.outputPath("delete-progress-light-wide.png"), animations: "disabled" });
  await progress.getByRole("button", { name: "取消删除", exact: true }).click();
  await expect(progress).toHaveCount(0);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("删除已取消：0/2");
  const actions = JSON.parse(await page.locator("html").getAttribute("data-file-actions"));
  expect(actions.filter(action => action.command === "sftp_delete_recursive")).toHaveLength(1);
  await expect(tree.getByRole("alert")).toContainText("未处理的项目将保留");
});

test("parent and child selections are previewed and deleted only once", async ({ page }) => {
  const tree = await ready(page, "directoryDeleteCount");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  const branch = tree.getByRole("button", { name: "branch", exact: true });
  await branch.click();
  await tree.getByRole("button", { name: "profile-a-child-1.txt", exact: true }).click({ modifiers: [modifier] });
  await expect(tree.locator(".remote-file-tree__selection-toolbar")).toContainText("已选 2 项");
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "删除", exact: true }).click();
  expect(JSON.parse(await page.locator("html").getAttribute("data-delete-previews"))).toHaveLength(1);
  await confirmDelete(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("删除完成：1/1");
  const actions = JSON.parse(await page.locator("html").getAttribute("data-file-actions"));
  expect(actions.filter(action => action.command === "sftp_delete_recursive")).toHaveLength(1);
});

test("same-connection navigation keeps editor rename notifications without returning to the old directory", async ({ page }) => {
  const tree = await ready(page, "holdMutation");
  await startMutation(page, tree, "rename"); await pending(page, 1);
  const path = tree.getByRole("textbox", { name: "文件列表根目录", exact: true });
  await path.fill("/next"); await path.press("Enter");
  await expect(tree).toContainText("profile-a-next.txt");
  await release(page);
  await expect(path).toHaveValue("/next");
  const callbacks = JSON.parse(await page.locator("html").getAttribute("data-rename-callbacks"));
  expect(callbacks).toEqual([{ oldPath: "/root/profile-a-root.txt", newPath: "/root/old-a.txt" }]);
});

test("an automatic transfer refresh does not invalidate a legitimate pending mutation", async ({ page }) => {
  const tree = await ready(page, "holdMutation");
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click(); await pending(page, 1);
  await startMutation(page, tree, "file", "created-after-refresh.txt"); await pending(page, 2);
  await release(page); await pending(page, 2);
  await release(page, false, 1); await pending(page, 1);
  const field = tree.getByRole("textbox", { name: "新建文件名称", exact: true });
  await expect(field).toBeDisabled();
  await release(page);
  await expect(page.locator("header output").first()).toHaveText("/root/created-after-refresh.txt");
  await expect(field).toHaveCount(0);
});

test("an upload refresh cannot replace an outstanding user navigation", async ({ page }) => {
  const tree = await ready(page, "holdRoot");
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click(); await pending(page, 1);
  const path = tree.getByRole("textbox", { name: "文件列表根目录", exact: true });
  await path.fill("/slow"); await path.press("Enter"); await pending(page, 2);
  await release(page); await pending(page, 2);
  await release(page, false, 1); await pending(page, 1);
  const reads = JSON.parse(await page.locator("html").getAttribute("data-tree-reads"));
  expect(reads.map(read => read.path)).toEqual(["/root", "/slow"]);
  await release(page);
  await expect(path).toHaveValue("/slow");
  await expect(tree).toContainText("profile-a-slow.txt");
});

test("a failed delete cancellation reports safe diagnostics and prevents the next deletion", async ({ page }) => {
  const tree = await ready(page, "holdDelete&extraFiles&cancelError");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  for (const name of ["profile-a-root.txt", "extra.txt"]) await tree.getByRole("button", { name, exact: true }).click({ modifiers: [modifier] });
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "删除", exact: true }).click();
  await confirmDelete(page); await pending(page, 1);
  await page.getByRole("region", { name: "正在删除", exact: true }).getByRole("button", { name: "取消删除", exact: true }).click();
  const alert = tree.getByRole("alert");
  await expect(alert).toContainText("后续项目不会继续删除");
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText("file_delete_cancel_failed", { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText("file_delete_cancel_failed", { exact: true })).toBeVisible();
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("删除已取消：1/2");
  const actions = JSON.parse(await page.locator("html").getAttribute("data-file-actions"));
  expect(actions.filter(action => action.command === "sftp_delete_recursive")).toHaveLength(1);
});

test("a late delete cancellation error cannot replace a completed result", async ({ page }) => {
  const tree = await ready(page, "holdDelete&lateCancelError");
  await requestDelete(page, tree); await confirmDelete(page); await pending(page, 1);
  await page.getByRole("region", { name: "正在删除", exact: true }).getByRole("button", { name: "取消删除", exact: true }).click();
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("删除完成：1/1");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("fixture:reject-tree-cancel"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(tree.getByRole("alert")).toHaveCount(0);
});

for (const failed of [false, true]) test(`old same-connection mutations cannot ${failed ? "report errors in" : "unlock"} a new directory's draft`, async ({ page }) => {
  const tree = await ready(page, "holdMutation");
  await startMutation(page, tree, "file"); await pending(page, 1);
  const path = tree.getByRole("textbox", { name: "文件列表根目录", exact: true });
  await path.fill("/next"); await path.press("Enter");
  await expect(tree).toContainText("profile-a-next.txt");
  await startMutation(page, tree, "file", "new-directory.txt"); await pending(page, 2);
  await release(page, failed);
  const field = tree.getByRole("textbox", { name: "新建文件名称", exact: true });
  await expect(field).toHaveValue("new-directory.txt"); await expect(field).toBeDisabled();
  await expect(tree.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("header output").first()).toBeEmpty();
  await release(page);
  await expect(page.locator("header output").first()).toHaveText("/next/new-directory.txt");
});

test("an external root change dismisses an unconfirmed stale deletion", async ({ page }) => {
  const tree = await ready(page, "externalRoot");
  await requestDelete(page, tree);
  await expect(page.getByRole("dialog", { name: "确认删除远程文件", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "切换根目录", exact: true }).evaluate(button => button.click());
  await expect(tree).toContainText("profile-a-next.txt");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.locator("html").getAttribute("data-file-actions")).toBeNull();
  await requestDelete(page, tree, "profile-a-next.txt");
  await expect(page.getByRole("dialog", { name: "确认删除远程文件", exact: true })).toContainText("/next/profile-a-next.txt");
});

test("planning cancellation with an unknown total is shown as cancelled without removing editor files", async ({ page }) => {
  const tree = await ready(page, "holdDelete&cancelResult");
  await requestDelete(page, tree); await confirmDelete(page); await pending(page, 1);
  await page.getByRole("region", { name: "正在删除", exact: true }).getByRole("button", { name: "取消删除", exact: true }).click();
  await expect(page.getByRole("region", { name: "正在删除", exact: true })).toHaveCount(0);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("删除已取消：0/1");
  await expect(page.locator("[data-removed]")).toBeEmpty();
  await expect(tree.getByRole("alert")).toContainText("未处理的项目将保留");
  await expect(tree).toContainText("profile-a-root.txt");
});
