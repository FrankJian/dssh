import { expect, test } from "@playwright/test";

function panel(page, local) { return page.getByRole(local ? "region" : "complementary", { name: local ? "本地文件列表" : "远程文件列表", exact: true }); }
function pathField(page, local) { return page.getByRole("textbox", { name: local ? "本地根路径" : "文件列表根目录", exact: true }); }
async function navigate(page, local, path) { const field = pathField(page, local); await field.fill(path); await field.press("Enter"); }
async function pending(page, count) { await expect.poll(async () => JSON.parse(await page.locator("html").getAttribute("data-pending-reads") ?? "[]").length).toBe(count); }
async function release(page, failed = false, index = 0) {
  await page.evaluate(async detail => {
    window.dispatchEvent(new CustomEvent("fixture:release-tree", { detail }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { failed, index });
}
async function ready(page, local, query = "") {
  await page.goto(`/tests/file-trees/index.html?${local ? "local&" : ""}${query}`);
  if (!query.includes("rootError") && !query.includes("holdHome")) await expect(panel(page, local).getByRole("button", { name: local ? "local-root.txt" : "profile-a-root.txt", exact: true })).toBeVisible();
}

for (const local of [true, false]) {
  const label = local ? "local" : "remote";
  for (const failed of [false, true]) test(`${label} tree ignores older root ${failed ? "errors" : "results"}`, async ({ page }) => {
    await ready(page, local, "holdRoot");
    await navigate(page, local, "/slow"); await pending(page, 1);
    await navigate(page, local, "/next");
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-next.txt`);
    await release(page, failed);
    await expect(pathField(page, local)).toHaveValue("/next");
    await expect(panel(page, local)).not.toContainText("slow.txt");
    await expect(panel(page, local).getByRole("alert")).toHaveCount(0);
  });

  test(`${label} tree retains a newer typed draft during root reads`, async ({ page }) => {
    await ready(page, local, "holdRoot");
    await navigate(page, local, "/slow"); await pending(page, 1);
    await pathField(page, local).fill("/not-submitted");
    await release(page);
    await expect(pathField(page, local)).toHaveValue("/not-submitted");
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-slow.txt`);
  });

  test(`${label} tree preserves the current directory on failed navigation`, async ({ page }) => {
    await ready(page, local, "holdRoot");
    await navigate(page, local, "/slow"); await pending(page, 1);
    await release(page, true);
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-root.txt`);
    const alert = panel(page, local).getByRole("alert");
    await expect(alert).not.toContainText("fixture-secret");
    await expect(alert.getByText("file_tree_root_failed", { exact: true })).toBeHidden();
    await alert.locator("summary").focus(); await page.keyboard.press("Enter");
    await expect(alert.getByText("file_tree_root_failed", { exact: true })).toBeVisible();
    await alert.getByRole("button", { name: "重试读取目录" }).click(); await pending(page, 1);
    await release(page);
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-slow.txt`);
    await expect(alert).toHaveCount(0);
  });

  test(`${label} initial root failure supports retry and safe diagnostics`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 490, height: 760 });
    await ready(page, local, `rootError&narrow&theme=${local ? "light" : "dark"}`);
    const tree = panel(page, local);
    const alert = tree.getByRole("alert");
    await expect(alert).toContainText("读取");
    await expect(alert).not.toContainText("fixture-secret");
    await expect(alert.getByText("sftp_error", { exact: true })).toBeHidden();
    await alert.locator("summary").click();
    await expect(alert.getByText("sftp_error", { exact: true })).toBeVisible();
    expect(await tree.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await tree.screenshot({ path: testInfo.outputPath(`${label}-root-error.png`), animations: "disabled" });
    await alert.getByRole("button", { name: "重试读取目录" }).click();
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-root.txt`);
    await expect(alert).toHaveCount(0);
  });

  test(`${label} child failure can be retried without clearing the tree`, async ({ page }) => {
    await ready(page, local, "childError");
    const tree = panel(page, local);
    await tree.getByRole("button", { name: "branch", exact: true }).click();
    const alert = tree.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-root.txt`);
    await expect(alert).not.toContainText("fixture-secret");
    await alert.getByRole("button", { name: "重试读取目录" }).click();
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-child-2.txt`);
    await expect(alert).toHaveCount(0);
  });

  test(`${label} pending children stay collapsed without duplicate reads`, async ({ page }) => {
    await ready(page, local, "holdChild");
    const tree = panel(page, local);
    const branch = tree.locator('button.remote-file-tree__row[title="/root/branch"]');
    await branch.click(); await pending(page, 1);
    await branch.click();
    await expect(branch).toHaveAttribute("aria-expanded", "false");
    await pending(page, 1); await release(page);
    await expect(branch).toHaveAttribute("aria-expanded", "false");
    await expect(tree).not.toContainText(`${local ? "local" : "profile-a"}-child-1.txt`);
    await branch.click();
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-child-1.txt`);
    await pending(page, 0);
  });

  for (const failed of [false, true]) test(`${label} old child ${failed ? "error" : "result"} cannot repopulate a refreshed root`, async ({ page }) => {
    await ready(page, local, "holdChild");
    const tree = panel(page, local);
    const branch = tree.locator('button.remote-file-tree__row[title="/root/branch"]');
    await branch.click(); await pending(page, 1);
    await navigate(page, local, "/root");
    await expect(branch).toHaveAttribute("aria-expanded", "false");
    await release(page, failed);
    await expect(tree.getByRole("alert")).toHaveCount(0);
    await branch.click(); await pending(page, 1); await release(page);
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-child-2.txt`);
    await expect(tree).not.toContainText("child-1.txt");
  });

  test(`${label} a late home result does not list or restore the old root`, async ({ page }) => {
    await ready(page, local, "holdHome"); await pending(page, 1);
    await navigate(page, local, "/next");
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-next.txt`);
    await release(page);
    await expect(pathField(page, local)).toHaveValue("/next");
    const reads = JSON.parse(await page.locator("html").getAttribute("data-tree-reads"));
    expect(reads.some(read => read.path === "/root")).toBe(false);
  });

  test(`${label} unmounted home reads cannot start another directory request`, async ({ page }) => {
    await ready(page, local, "holdHome"); await pending(page, 1);
    await page.getByRole("button", { name: "切换挂载", exact: true }).click();
    await release(page);
    expect(await page.locator("html").getAttribute("data-tree-reads")).toBeNull();
    await page.getByRole("button", { name: "切换挂载", exact: true }).click();
    await pending(page, 1); await release(page);
    await expect(panel(page, local)).toContainText(`${local ? "local" : "profile-a"}-root.txt`);
  });

  test(`${label} a failed refresh retains expanded cached children`, async ({ page }) => {
    await ready(page, local, "rootRefreshError");
    const tree = panel(page, local);
    await tree.getByRole("button", { name: "branch", exact: true }).click();
    const child = `${local ? "local" : "profile-a"}-child-1.txt`;
    await expect(tree).toContainText(child);
    await tree.getByRole("button", { name: local ? "刷新" : "刷新文件列表", exact: true }).click();
    await expect(tree.getByRole("alert")).toBeVisible();
    await expect(tree).toContainText(child);
    await expect(pathField(page, local)).toHaveValue("/root");
    await expect(tree.getByRole("status")).toHaveCount(0);
  });

  test(`${label} failed root navigation does not leave cancelled child reads spinning`, async ({ page }) => {
    await ready(page, local, "holdChild&holdRoot");
    const tree = panel(page, local);
    const branch = tree.locator('button.remote-file-tree__row[title="/root/branch"]');
    await branch.click(); await pending(page, 1);
    await navigate(page, local, "/slow"); await pending(page, 2);
    await release(page, true, 1);
    await expect(tree.getByRole("alert")).toBeVisible();
    await expect(branch).not.toContainText("读取中");
    await release(page);
    await expect(tree).not.toContainText("child-1.txt");
    await branch.click(); await pending(page, 1); await release(page);
    await expect(tree).toContainText(`${local ? "local" : "profile-a"}-child-2.txt`);
  });
}

for (const failed of [false, true]) test(`remote child ${failed ? "error" : "result"} is isolated across profiles with the same root`, async ({ page }) => {
  await ready(page, false, "holdChild");
  const tree = panel(page, false);
  const branch = tree.locator('button.remote-file-tree__row[title="/root/branch"]');
  await branch.click(); await pending(page, 1);
  await page.getByRole("button", { name: "切换连接", exact: true }).click();
  await expect(tree).toContainText("profile-b-root.txt");
  await branch.click(); await pending(page, 2);
  await release(page, false, 1);
  await expect(tree).toContainText("profile-b-child-1.txt");
  await release(page, failed);
  await expect(tree).not.toContainText("profile-a-child");
  await expect(tree.getByRole("alert")).toHaveCount(0);
});

for (const failed of [false, true]) test(`newer child refresh survives an older ${failed ? "error" : "result"}`, async ({ page }) => {
  await ready(page, false, "holdChild");
  const tree = panel(page, false);
  const branch = tree.locator('button.remote-file-tree__row[title="/root/branch"]');
  await branch.click(); await pending(page, 1);
  await branch.click({ button: "right" });
  await page.getByRole("menu", { name: "文件操作", exact: true }).getByRole("menuitem", { name: "新建文件", exact: true }).click();
  await tree.getByRole("textbox", { name: "新建文件名称", exact: true }).fill("created.txt");
  await tree.getByRole("button", { name: "确定", exact: true }).click();
  await pending(page, 2);
  await release(page, false, 1);
  await expect(tree).toContainText("profile-a-child-2.txt");
  await release(page, failed);
  await expect(tree).toContainText("profile-a-child-2.txt");
  await expect(tree).not.toContainText("profile-a-child-1.txt");
  await expect(tree.getByRole("alert")).toHaveCount(0);
});
