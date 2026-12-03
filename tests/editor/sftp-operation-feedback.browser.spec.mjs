import { expect, test } from "@playwright/test";

async function ready(page, query) {
  await page.goto(`/tests/transfers/index.html?${query}`);
  for (const title of ["服务器", "本机"]) await expect(page.getByRole("listbox", { name: `${title}目录内容`, exact: true }).getByRole("option").first()).toBeVisible();
}
async function safeDetails(alert, code) {
  await expect(alert).not.toContainText("fixture-secret");
  await expect(alert.getByText(code, { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText(code, { exact: true })).toBeVisible();
}
async function openAction(page, side, kind) {
  const title = side === "remote" ? "服务器" : "本机";
  const pane = page.locator(`.sftp-dual-browser__pane[data-sftp-native-side="${side}"]`);
  if (kind === "file" || kind === "directory") await pane.getByRole("button", { name: kind === "file" ? "新建文件" : "新建目录", exact: true }).click();
  else {
    await pane.getByRole("option", { name: /file-00/ }).click({ button: "right" });
    await page.getByRole("menu", { name: `${title}文件操作` }).getByRole("menuitem", { name: kind === "rename" ? /^重命名/ : /^删除/ }).click();
  }
  return page.getByRole("dialog", { name: kind === "directory" ? `新建${title}目录` : kind === "file" ? "新建文件" : kind === "rename" ? "重命名" : /^删除 /, exact: kind !== "delete" });
}
async function download(page, file, action = "下载到本机当前目录") {
  await page.getByRole("listbox", { name: "服务器目录内容" }).getByRole("option", { name: new RegExp(file) }).click({ button: "right" });
  await page.getByRole("menu", { name: "服务器文件操作" }).getByRole("menuitem", { name: action, exact: true }).click();
}

test("file creation failure keeps the name and offers safe details", async ({ page }) => {
  await page.goto("/tests/transfers/index.html?fileActionError");
  const pane = page.locator('.sftp-dual-browser__pane[data-sftp-native-side="remote"]');
  await pane.getByRole("button", { name: "新建文件", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建文件", exact: true });
  await dialog.getByLabel("名称", { exact: true }).fill("retained.txt");
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(dialog.getByRole("alert")).not.toContainText("fixture-secret");
  await expect(dialog.getByLabel("名称", { exact: true })).toHaveValue("retained.txt");
  await expect(dialog.getByText("io_error", { exact: true })).toBeHidden();
  await dialog.locator("summary").click();
  await expect(dialog.getByText("io_error", { exact: true })).toBeVisible();
});

for (const side of ["remote", "local"]) for (const kind of ["file", "directory", "rename", "delete"]) {
  if (side === "remote" && kind === "file") continue;
  test(`${side} ${kind} failure preserves context and safe diagnostics`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 490, height: 760 });
    await ready(page, `fileActionError&theme=${side === "local" ? "light" : "dark"}&color=%236b72c4`);
    const dialog = await openAction(page, side, kind);
    const field = dialog.getByLabel(kind === "directory" ? "目录名" : "名称", { exact: true });
    if (kind !== "delete") await field.fill("retained-name");
    else {
      await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
      expect(await page.locator("html").getAttribute("data-action-calls")).toBeNull();
    }
    const submit = dialog.getByRole("button", { name: kind === "directory" ? "创建" : kind === "delete" ? "永久删除" : "确定", exact: true });
    await submit.click();
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("文件系统操作失败");
    if (kind !== "delete") await expect(field).toHaveValue("retained-name");
    else await expect(dialog).toContainText("file-00.bin");
    await safeDetails(alert, "io_error");
    await expect(submit).toBeEnabled();
    if (kind === "directory" || (side === "remote" && kind === "delete")) await dialog.screenshot({ path: testInfo.outputPath(`${side}-${kind}-error.png`), animations: "disabled" });
    await submit.click();
    await expect(page.locator("html")).toHaveAttribute("data-action-calls", "2");
  });
}

test("name validation clears an older operation code without submitting", async ({ page }) => {
  await ready(page, "fileActionError");
  const dialog = await openAction(page, "remote", "file");
  await dialog.getByLabel("名称", { exact: true }).fill("retained.txt");
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("文件系统操作失败");
  await dialog.getByLabel("名称", { exact: true }).fill("invalid/name");
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("不能包含路径分隔符");
  await expect(dialog.locator("summary")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-action-calls", "1");
});

test("unknown action errors use a reviewed fallback", async ({ page }) => {
  await ready(page, "fileActionError&unknownActionError");
  const dialog = await openAction(page, "remote", "file");
  await dialog.getByLabel("名称", { exact: true }).fill("retained.txt");
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("文件操作失败");
  await safeDetails(dialog.getByRole("alert"), "file_action_failed");
});

test("a failed download does not stop the next file or leak raw queue errors", async ({ page }) => {
  await ready(page, "queue&transferFailure");
  const remote = page.getByRole("listbox", { name: "服务器目录内容" });
  await remote.getByRole("option", { name: /file-00/ }).click();
  await remote.getByRole("option", { name: /file-01/ }).click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
  await download(page, "file-00");
  const queue = page.locator('[aria-label="传输列表"]');
  await expect(queue.locator("small").filter({ hasText: /^失败/ })).toHaveCount(1);
  await expect(queue.getByText("已完成", { exact: true })).toHaveCount(1);
  await safeDetails(page.getByRole("alert"), "sftp_download_error");
  await expect(page.locator("body")).not.toContainText("fixture-secret");
  await expect(page.locator(".sftp-dual-browser__summary")).toContainText("成功 1，失败 1");
});

test("download directory picker failure creates no transfer task", async ({ page }) => {
  await ready(page, "queue&pickerError");
  await download(page, "file-00", "下载到…");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法选择下载目录");
  await safeDetails(alert, "file_picker_failed");
  await expect(page.getByRole("region", { name: "正在下载", exact: true })).toHaveCount(0);
});

test("revealing a completed download reports safe native errors", async ({ page }) => {
  await ready(page, "queue&transferFailure&revealError");
  await download(page, "file-01");
  await page.getByRole("button", { name: "打开所在目录：file-01.bin", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法打开下载位置");
  await safeDetails(alert, "file_reveal_failed");
});

test("cancel failure directs the user to the current transfer state", async ({ page }) => {
  await ready(page, "queue&cancelError");
  await download(page, "file-00");
  const progress = page.getByRole("region", { name: "正在下载", exact: true });
  await expect(progress).toContainText("file-00.bin");
  await progress.getByRole("button").click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("查看传输列表中的当前状态");
  await safeDetails(alert, "file_transfer_cancel_failed");
  await page.getByRole("button", { name: "完成当前传输", exact: true }).click();
});

test("upload failure keeps the local selection and exposes a safe code", async ({ page }) => {
  await ready(page, "queue&transferFailure");
  const local = page.getByRole("listbox", { name: "本机目录内容", exact: true });
  await local.getByRole("option", { name: /local-00/ }).click({ button: "right" });
  await page.getByRole("menu", { name: "本机文件操作" }).getByRole("menuitem", { name: /^上传/ }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("传输失败");
  await safeDetails(alert, "sftp_upload_error");
  await expect(page.locator("body")).not.toContainText("fixture-secret");
  await expect(local.getByRole("option", { name: /local-00/ })).toHaveAttribute("aria-selected", "true");
});

test("copy cleanup failure remains a warning even when its text says cancelled", async ({ page }) => {
  await ready(page, "copyCleanupError");
  const local = page.locator('.sftp-dual-browser__pane[data-sftp-native-side="local"]');
  await local.getByRole("button", { name: "右栏切换到服务器或 JumpServer 资产", exact: true }).click();
  await local.getByRole("option", { name: /folder/ }).dblclick();
  await expect(local.getByRole("listbox")).not.toContainText("file-00");
  const remote = page.locator('.sftp-dual-browser__pane[data-sftp-native-side="remote"]');
  await remote.getByRole("option", { name: /file-00/ }).click({ button: "right" });
  await page.getByRole("menu", { name: "服务器文件操作" }).getByRole("menuitem", { name: "复制到另一栏", exact: true }).click();
  const progress = page.getByRole("region", { name: "正在复制", exact: true });
  await expect(progress).toBeVisible();
  await progress.getByRole("button").click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("目标可能保留部分文件");
  await safeDetails(alert, "sftp_copy_cleanup");
  await expect(page.getByRole("region", { name: "正在复制", exact: true })).toHaveCount(0);
});

test("late cancellation errors cannot replace a completed transfer", async ({ page }) => {
  await ready(page, "queue&lateCancelError");
  await download(page, "file-00");
  const progress = page.getByRole("region", { name: "正在下载", exact: true });
  await expect(progress).toContainText("file-00.bin");
  await progress.getByRole("button").click();
  await expect(page.locator("html")).toHaveAttribute("data-cancel-pending", "true");
  await page.getByRole("button", { name: "完成当前传输", exact: true }).click();
  await expect(progress).toHaveCount(0);
  await expect(page.locator(".sftp-dual-browser__summary")).toContainText("传输完成");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("fixture:reject-cancel"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("acknowledged download cancellation retains its cancelled state", async ({ page }) => {
  await ready(page, "queue");
  await download(page, "file-00");
  const progress = page.getByRole("region", { name: "正在下载", exact: true });
  await expect(progress).toContainText("file-00.bin");
  await progress.getByRole("button").click();
  await expect(progress).toHaveCount(0);
  await expect(page.locator(".sftp-dual-browser__summary")).toContainText("传输已取消");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
