import { expect, test } from "@playwright/test";

test("asset SFTP can queue more downloads from the right-click menu", async ({ page }) => {
  await page.goto("/tests/transfers/index.html?queue");
  const remote = page.getByRole("listbox", { name: "服务器目录内容" });
  const menu = page.getByRole("menu", { name: "服务器文件操作" });
  const download = async (name, action = "下载到本机当前目录") => {
    await remote.getByRole("option", { name: new RegExp(name) }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const progress = page.getByRole("region", { name: "正在下载" });
  const queue = page.locator('[aria-label="传输列表"]');
  const finish = () => page.getByRole("button", { name: "完成当前传输" }).click();

  await download("file-00");
  await expect(progress).toContainText("file-00.bin");
  await expect(queue.getByRole("button", { name: /打开所在目录/ })).toHaveCount(0);
  await page.setViewportSize({ width: 700, height: 720 });
  await page.getByRole("button", { name: "切换深浅" }).click();
  await page.getByRole("button", { name: "自定义配色" }).click();
  await download("file-01");
  await expect(queue.getByText("file-01.bin")).toBeVisible();
  await expect(progress).toContainText("file-00.bin");
  await download("file-02");
  const cancelPending = queue.getByRole("button", { name: "取消等待下载：file-02.bin" });
  await cancelPending.focus();
  await page.keyboard.press("Enter");
  await expect(queue.getByText("file-02.bin")).toHaveCount(0);

  await download("file-00");
  await download("file-03", "下载到…");
  await expect(queue.getByText("等待中")).toHaveCount(3);
  await page.getByRole("listbox", { name: "本机目录内容" }).getByRole("option", { name: /folder/ }).dblclick();
  await expect(page.getByRole("navigation", { name: "本机目录路径" })).toContainText("folder");

  await finish();
  await expect(progress).toContainText("file-01.bin");
  await queue.getByRole("button", { name: "打开所在目录：file-00.bin" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-revealed", '["/local/file-00.bin"]');
  await finish();
  await expect(page.getByRole("heading", { name: /目标目录存在/ })).toBeVisible();
  await page.getByRole("button", { name: "跳过同名项目" }).click();
  await expect(progress).toContainText("file-03.bin");
  await finish();
  await expect(progress).toHaveCount(0);
  await expect(page.locator("output")).toHaveText("/local/file-00.bin, /local/file-01.bin, /chosen/file-03.bin");
  await queue.getByRole("button", { name: "打开所在目录：file-03.bin" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-revealed", '["/chosen/file-03.bin"]');
});
