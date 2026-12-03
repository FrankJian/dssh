import { expect, test } from "@playwright/test";

async function ready(page, query = "") {
  await page.goto(`/tests/file-trees/index.html?${query}`);
  const tree = page.getByRole("complementary", { name: "远程文件列表", exact: true });
  await expect(tree.getByRole("button", { name: "profile-a-root.txt", exact: true })).toBeVisible();
  return tree;
}
async function transfers(page) { return JSON.parse(await page.locator("html").getAttribute("data-tree-transfers") ?? "[]"); }
async function release(page, failed = false, index = 0) {
  await page.evaluate(async detail => {
    window.dispatchEvent(new CustomEvent("fixture:release-tree", { detail }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { failed, index });
}
async function details(alert, code) {
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText(code, { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText(code, { exact: true })).toBeVisible();
}
const progress = page => page.locator(".file-transfer-progress");
async function download(page, tree) {
  await tree.getByRole("button", { name: "下载 profile-a-root.txt", exact: true }).click();
  await expect(progress(page)).toBeVisible();
}
async function selectDownloadBatch(page, tree, wait = true) {
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await tree.getByRole("button", { name: "profile-a-root.txt", exact: true }).click({ modifiers: [modifier] });
  await tree.getByRole("button", { name: "branch", exact: true }).click({ modifiers: [modifier] });
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "下载", exact: true }).click();
  if (wait) await expect(progress(page)).toBeVisible();
}

for (const direction of ["upload", "download"]) test(`cancelling a tree ${direction} stops the entire batch`, async ({ page }) => {
  const tree = await ready(page);
  if (direction === "upload") await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  else await selectDownloadBatch(page, tree);
  await expect(progress(page)).toBeVisible();
  await progress(page).getByRole("button").click();
  await expect(progress(page)).toHaveCount(0);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输已取消");
  expect(await transfers(page)).toHaveLength(1);
  await expect(tree.getByRole("alert")).toHaveCount(0);
});

test("failed uploads continue the batch with reviewed diagnostics", async ({ page }) => {
  const tree = await ready(page, "transferError");
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("1/2，失败 1");
  expect(await transfers(page)).toHaveLength(2);
  await details(tree.getByRole("alert"), "sftp_error");
});

test("failed downloads continue to directory archives without losing the batch result", async ({ page }) => {
  const tree = await ready(page, "transferError");
  await selectDownloadBatch(page, tree, false);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("1/2，失败 1");
  expect((await transfers(page)).map(request => request.command)).toEqual(["sftp_download", "sftp_download_dir"]);
  await details(tree.getByRole("alert"), "sftp_error");
});

for (const direction of ["upload", "download"]) test(`${direction} picker errors are handled without starting transfers`, async ({ page }) => {
  const tree = await ready(page, "pickerError");
  await tree.getByRole("button", { name: direction === "upload" ? "上传文件到当前根目录" : "下载 profile-a-root.txt", exact: true }).click();
  await details(tree.getByRole("alert"), "file_picker_failed");
  expect(await transfers(page)).toHaveLength(0);
  await expect(tree.getByRole("button", { name: "上传文件到当前根目录", exact: true })).toBeEnabled();
});

test("cancelling a file picker leaves no false transfer result", async ({ page }) => {
  const tree = await ready(page, "cancelPicker");
  await tree.getByRole("button", { name: "下载 profile-a-root.txt", exact: true }).click();
  expect(await transfers(page)).toHaveLength(0);
  await expect(tree.getByRole("alert")).toHaveCount(0);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toHaveCount(0);
});

test("the transfer lock also covers an outstanding file picker", async ({ page }) => {
  const tree = await ready(page, "holdPicker");
  await tree.getByRole("button", { name: "下载 profile-a-root.txt", exact: true }).evaluate(button => { button.click(); button.click(); });
  await expect(page.locator("html")).toHaveAttribute("data-tree-pickers", "1");
  await expect(tree.getByRole("button", { name: "上传文件到当前根目录", exact: true, includeHidden: true })).toBeDisabled();
  await release(page);
  await expect(progress(page)).toBeVisible();
  expect(await transfers(page)).toHaveLength(1);
});

test("late cancellation errors cannot overwrite a completed file", async ({ page }) => {
  const tree = await ready(page, "lateCancelError");
  await download(page, tree);
  await progress(page).getByRole("button").click();
  await expect(page.locator("html")).toHaveAttribute("data-tree-cancels", "1");
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输完成：1/1");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("fixture:reject-tree-cancel"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(tree.getByRole("alert")).toHaveCount(0);
});

test("cancel failure is visible and still prevents subsequent uploads", async ({ page }) => {
  const tree = await ready(page, "cancelError");
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  await expect(progress(page)).toBeVisible();
  await progress(page).getByRole("button").click();
  await details(tree.getByRole("alert"), "file_transfer_cancel_failed");
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输已取消：1/2");
  expect(await transfers(page)).toHaveLength(1);
});

test("a completed download keeps its result when cancellation loses the race", async ({ page }) => {
  const tree = await ready(page, "cancelRace");
  await download(page, tree); await progress(page).getByRole("button").click();
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输完成：1/1");
});

for (const failed of [false, true]) test(`old connection transfer ${failed ? "errors" : "results"} cannot alter a new transfer`, async ({ page }) => {
  const tree = await ready(page);
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  await expect(progress(page)).toBeVisible();
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await expect(tree).toContainText("profile-b-root.txt");
  await expect(progress(page)).toHaveCount(0);
  await tree.getByRole("button", { name: "下载 profile-b-root.txt", exact: true }).click();
  await expect(progress(page)).toContainText("profile-b-root.txt");
  await release(page, failed);
  await expect(progress(page)).toContainText("profile-b-root.txt");
  await expect(tree.getByRole("alert")).toHaveCount(0);
  const requests = await transfers(page);
  expect(requests).toHaveLength(2);
  expect(requests.map(request => request.args.profileId)).toEqual(["profile-a", "profile-b"]);
  await release(page);
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输完成：1/1");
});

test("an old connection's file picker cannot start a transfer after switching", async ({ page }) => {
  const tree = await ready(page, "holdPicker");
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-tree-pickers", "1");
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await expect(tree).toContainText("profile-b-root.txt");
  await release(page);
  expect(await transfers(page)).toHaveLength(0);
  await expect(progress(page)).toHaveCount(0);
});

for (const failure of [false, true]) test(`native tree drop ${failure ? "reports positioning errors" : "uploads into the hovered directory"}`, async ({ page }) => {
  await page.addInitScript(() => { window.isTauri = true; });
  const tree = await ready(page, failure ? "nativeMeasureError" : "");
  const box = await tree.getByRole("button", { name: "branch", exact: true }).boundingBox();
  await page.evaluate(point => window.dispatchEvent(new CustomEvent("fixture:tree-native", { detail: point })), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  if (failure) {
    await details(tree.getByRole("alert"), "file_drop_position_failed");
    expect(await transfers(page)).toHaveLength(0);
  } else {
    await expect(progress(page)).toContainText("native.bin");
    expect((await transfers(page))[0].args.remotePath).toBe("/root/branch/native.bin");
  }
});

test("progress only accepts the current operation and stays within the narrow viewport", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 620 });
  const tree = await ready(page, "narrow&theme=dark");
  await download(page, tree);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("fixture:tree-progress", { detail: { operationId: "unrelated", name: "wrong.bin" } })));
  await expect(progress(page)).not.toContainText("wrong.bin");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("fixture:tree-progress")));
  await expect(progress(page)).toContainText("current.bin");
  await expect(progress(page).getByRole("progressbar")).toHaveAttribute("value", "25");
  await tree.locator(".remote-file-tree__body").evaluate(element => element.scrollTo(0, 99999));
  const bounds = await progress(page).boundingBox();
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(620);
  expect(await tree.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await tree.screenshot({ path: testInfo.outputPath("tree-transfer-progress-dark-narrow.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await tree.evaluate(element => { element.parentElement.style.width = "380px"; document.documentElement.dataset.theme = "light"; });
  await tree.screenshot({ path: testInfo.outputPath("tree-transfer-progress-light-wide.png"), animations: "disabled" });
});

test("a modal covering the tree cannot become a native upload target", async ({ page }) => {
  await page.addInitScript(() => { window.isTauri = true; });
  const tree = await ready(page);
  const box = await tree.getByRole("button", { name: "branch", exact: true }).boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() => {
    const dialog = document.createElement("dialog"); dialog.id = "external-modal";
    dialog.textContent = "synthetic external modal"; document.body.append(dialog); dialog.showModal();
  });
  await page.evaluate(async point => {
    window.dispatchEvent(new CustomEvent("fixture:tree-native", { detail: point }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, point);
  expect(await transfers(page)).toHaveLength(0);
  await page.evaluate(() => { document.getElementById("external-modal").close(); });
  await page.evaluate(point => window.dispatchEvent(new CustomEvent("fixture:tree-native", { detail: point })), point);
  await expect(progress(page)).toContainText("native.bin");
});

test("modifier selection adds, ranges and removes without opening or expanding entries", async ({ page }) => {
  const tree = await ready(page);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  const branch = tree.getByRole("button", { name: "branch", exact: true });
  const file = tree.getByRole("button", { name: "profile-a-root.txt", exact: true });
  await branch.click({ modifiers: [modifier] });
  await file.click({ modifiers: ["Shift"] });
  await expect(tree.locator(".remote-file-tree__selection-toolbar")).toContainText("已选 2 项");
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("header output").first()).toBeEmpty();
  await file.click({ modifiers: [modifier] });
  await expect(tree.locator(".remote-file-tree__selection-toolbar")).toContainText("已选 1 项");
  await expect(file).toHaveAttribute("data-selected", "false");
});

test("dragging an existing multi selection moves every selected path", async ({ page }) => {
  const tree = await ready(page, "extraFiles");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  const file = tree.getByRole("button", { name: "profile-a-root.txt", exact: true });
  await file.click({ modifiers: [modifier] });
  await tree.getByRole("button", { name: "extra.txt", exact: true }).click({ modifiers: [modifier] });
  const source = await file.boundingBox();
  const target = await tree.getByRole("button", { name: "branch", exact: true }).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down(); await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 }); await page.mouse.up();
  await expect(page.locator("html")).toHaveAttribute("data-file-actions", /sftp_move_entries/);
  const actions = JSON.parse(await page.locator("html").getAttribute("data-file-actions"));
  expect(actions[0].args.sources).toEqual(["/root/profile-a-root.txt", "/root/extra.txt"]);
});

test("unmounting the tree does not append more files after the active RPC finishes", async ({ page }) => {
  const tree = await ready(page);
  await tree.getByRole("button", { name: "上传文件到当前根目录", exact: true }).click();
  await expect(progress(page)).toBeVisible();
  await page.getByRole("button", { name: "切换挂载", exact: true }).click();
  await release(page);
  expect(await transfers(page)).toHaveLength(1);
});

test("a failed save picker mid batch reports a stopped batch rather than completion", async ({ page }) => {
  const tree = await ready(page, "extraFiles&instantTransfer&secondPickerError");
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  for (const name of ["profile-a-root.txt", "extra.txt", "branch"]) await tree.getByRole("button", { name, exact: true }).click({ modifiers: [modifier] });
  await tree.locator(".remote-file-tree__selection-toolbar").getByRole("button", { name: "下载", exact: true }).click();
  await expect(tree.locator(".remote-file-tree__transfer-summary")).toContainText("传输已停止：1/3，失败 1");
  await details(tree.getByRole("alert"), "file_picker_failed");
  expect(await transfers(page)).toHaveLength(1);
  await expect(page.locator("html")).toHaveAttribute("data-tree-pickers", "2");
});
