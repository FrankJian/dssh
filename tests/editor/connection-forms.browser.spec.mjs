import { expect, test } from "@playwright/test";

test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });

test("new connection forms show required information before optional organization", async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 720 });
  await page.goto("/tests/sidebar/index.html?reset&connectionFormError");
  await page.getByRole("button", { name: "连接管理", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const create = () => page.getByRole("button", { name: "新建连接", exact: true }).last().click();
  const protocol = async (name) => {
    await dialog.getByRole("button", { name: "连接类型", exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const close = async () => {
    await dialog.getByRole("button", { name: "关闭编辑器" }).click();
    await expect(dialog).toHaveCount(0);
  };
  const noOverflow = async () => expect(await dialog.evaluate((node) => {
    const body = node.querySelector(".profile-form__scroll, .rdp-editor__body, .smb-editor__body");
    return body.scrollWidth <= body.clientWidth + 1;
  })).toBe(true);

  await create();
  await expect(dialog.getByRole("heading", { name: "连接信息" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "认证", exact: true })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "连接图标" })).toBeHidden();
  await dialog.locator("summary").filter({ hasText: "图标、目录与标签" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("group", { name: "连接图标" })).toBeVisible();
  await protocol("SFTP");
  await expect(dialog.getByRole("heading", { name: "新建 SFTP 连接" })).toBeVisible();
  await noOverflow();

  await protocol("RDP");
  await expect(dialog.getByRole("heading", { name: "服务器身份验证" })).toBeVisible();
  await dialog.getByLabel("名称", { exact: true }).fill("合成桌面");
  await dialog.getByLabel("Windows 主机").fill("desktop.example.test");
  await dialog.getByLabel("用户名", { exact: true }).fill("fixture");
  await noOverflow();
  await dialog.getByRole("button", { name: "保存连接" }).click();
  await expect(dialog.getByRole("alert")).toContainText("无法写入连接配置");
  await expect(dialog.getByText("storage_error")).toBeHidden();
  await dialog.getByText("错误详情", { exact: true }).click();
  await expect(dialog.getByText("storage_error")).toBeVisible();
  await expect(dialog.getByText(/synthetic (internal|sensitive)/)).toHaveCount(0);
  await expect(dialog.getByLabel("名称", { exact: true })).toHaveValue("合成桌面");
  await close();

  await create();
  await protocol("JumpServer");
  await expect(dialog.getByRole("heading", { name: "平台信息" })).toBeVisible();
  await expect(dialog.getByLabel("组织 ID")).toBeVisible();
  await noOverflow();
  await close();

  await create();
  await protocol("网络共享 (SMB)");
  await expect(dialog.getByRole("heading", { name: "共享信息" })).toBeVisible();
  await expect(dialog.getByLabel("共享路径")).toBeVisible();
  await noOverflow();
});
