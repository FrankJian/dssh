import { expect, test } from "@playwright/test";

test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });

const protocols = [
  { type: "ssh", name: "QA SSH", id: "form-ssh", title: "SSH", field: "名称", endpoint: "主机（IP 或域名）", address: "server.example.test", command: "update_ssh_profile" },
  { type: "sftp", name: "QA SFTP", id: "form-sftp", title: "SFTP", field: "名称", endpoint: "主机（IP 或域名）", address: "server.example.test", command: "update_ssh_profile" },
  { type: "rdp", name: "QA RDP", id: "form-rdp", title: "RDP", field: "名称", endpoint: "Windows 主机", address: "desktop.example.test", command: "save_rdp_profile" },
  { type: "smb", name: "QA SMB", id: "form-smb", title: "SMB 网络共享", field: "连接名称", endpoint: "共享路径", address: "smb://server.example.test/share", command: "save_smb_profile" },
  { type: "jumpserver", name: "QA JumpServer", id: "form-jms", title: "JumpServer", field: "连接名称", endpoint: "Core HTTPS 地址", address: "https://core.example.test", command: "save_jumpserver_profile" },
];

async function openLibrary(page, suffix = "") {
  const query = new URLSearchParams(`reset&connectionFormQA&color=%236b72c4${suffix}`);
  if (!query.has("theme")) query.set("theme", "dark");
  await page.goto(`/tests/sidebar/index.html?${query}`);
  await page.getByRole("button", { name: "连接管理", exact: true }).click();
}

test.describe("Windows SMB form", () => {
  test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  test("retains UNC path and selected drive letter at narrow width", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 490, height: 720 });
    await openLibrary(page);
    await page.locator('article[data-profile-type="smb"]').getByRole("button", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("映射盘符", { exact: true })).toHaveValue("Z");
    await dialog.getByLabel("共享路径", { exact: true }).fill("\\\\files.example.test\\share");
    await dialog.getByLabel("映射盘符", { exact: true }).fill("Y");
    await checkKeyboard(page, dialog);
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await dialog.screenshot({ path: testInfo.outputPath("windows-smb-edit.png"), animations: "disabled" });
    await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const request = await page.evaluate(() => JSON.parse(document.documentElement.dataset.connectionSave));
    expect(request.sharePath).toBe("\\\\files.example.test\\share");
    expect(request.driveLetter).toBe("Y");
    expect(request.id).toBe("form-smb");
  });
});

async function checkKeyboard(page, dialog) {
  const close = dialog.getByRole("button", { name: "关闭编辑器", exact: true });
  const save = dialog.getByRole("button", { name: /^(保存连接|保存修改|创建配置)$/ });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(save).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
}

async function returnToLibrary(page, protocol) {
  if (protocol.type === "jumpserver") {
    const workspace = page.getByRole("region", { name: "JumpServer 资产工作台" });
    await expect(workspace).toBeVisible();
    await workspace.getByRole("group", { name: "JumpServer 工作台操作" }).getByRole("button", { name: "返回连接管理", exact: true }).click();
  } else await page.getByRole("button", { name: "连接管理", exact: true }).click();
}

for (const protocol of protocols) {
  test(`${protocol.title} new form submits at narrow width`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 490, height: 720 });
    await openLibrary(page, "&theme=light");
    await page.getByRole("button", { name: "新建连接", exact: true }).last().click();
    const dialog = page.getByRole("dialog");
    if (protocol.type !== "ssh") {
      await dialog.getByRole("button", { name: "连接类型", exact: true }).click();
      await page.getByRole("option", { name: protocol.type === "smb" ? "网络共享 (SMB)" : protocol.title, exact: true }).click();
    }
    if (protocol.type === "sftp") {
      await expect(dialog.getByRole("button", { name: "连接类型", exact: true })).toBeFocused();
      await page.keyboard.press("Tab");
    }
    const initialFocus = await page.evaluate(() => ({ tag: document.activeElement.tagName, label: document.activeElement.getAttribute("aria-label"), inDialog: Boolean(document.activeElement.closest('[role="dialog"]')) }));
    await expect(dialog.getByLabel(protocol.field, { exact: true }), JSON.stringify(initialFocus)).toBeFocused();
    await dialog.getByLabel(protocol.field, { exact: true }).fill(`新建 ${protocol.name}`);
    await dialog.getByLabel(protocol.endpoint).fill(protocol.address);
    const username = protocol.type === "jumpserver" ? "JumpServer 用户名" : "用户名";
    if (protocol.type !== "smb") await dialog.getByLabel(username, { exact: true }).fill("fixture");
    await checkKeyboard(page, dialog);
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await dialog.screenshot({ path: testInfo.outputPath(`${protocol.type}-new.png`), animations: "disabled" });
    await dialog.getByRole("button", { name: /^(保存连接|保存修改|创建配置)$/ }).click();
    await expect(dialog).toHaveCount(0);
    const request = await page.evaluate(() => JSON.parse(document.documentElement.dataset.connectionSave));
    expect(request.name).toBe(`新建 ${protocol.name}`);
    expect(request.id || null).toBeNull();
    expect(request.sourceId || null).toBeNull();
    if (["ssh", "sftp"].includes(protocol.type)) {
      expect(request.command).toBe("create_ssh_profile");
      expect(request.connectionType).toBe(protocol.type);
    }
    await returnToLibrary(page, protocol);
    await expect(page.locator("article .conn-card__name").filter({ hasText: `新建 ${protocol.name}` })).toHaveCount(1);
  });

  for (const clone of [false, true]) {
    test(`${protocol.title} ${clone ? "clone" : "edit"} preserves configuration and keyboard paths`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: clone ? 1280 : 490, height: 720 });
      await openLibrary(page, clone ? "&theme=light" : "");
      const row = page.locator(`article[data-profile-type="${protocol.type}"]`).filter({ hasText: protocol.name });
      const trigger = row.getByRole("button", { name: clone ? "克隆" : "编辑", exact: true });
      await trigger.click();
      const dialog = page.getByRole("dialog");
      const name = dialog.getByLabel(protocol.field, { exact: true });
      await expect(name).toHaveValue(`${protocol.name}${clone ? " 克隆" : ""}`);
      await expect(name).toBeFocused();
      await expect(dialog.getByLabel(protocol.endpoint)).toHaveValue(protocol.address);
      for (const input of await dialog.locator('input[type="password"]').all()) await expect(input).toHaveValue("");
      await checkKeyboard(page, dialog);
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await dialog.screenshot({ path: testInfo.outputPath(`${protocol.type}-${clone ? "clone" : "edit"}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.press("Enter");
      await name.fill(`${protocol.name} ${clone ? "副本" : "修改"}`);
      await dialog.getByRole("button", { name: /^(保存连接|保存修改|创建配置)$/ }).click();
      await expect(dialog).toHaveCount(0);
      const request = await page.evaluate(() => JSON.parse(document.documentElement.dataset.connectionSave));
      expect(request.name).toBe(`${protocol.name} ${clone ? "副本" : "修改"}`);
      expect(request.hasSecret).toBe(false);
      expect(request.hasPassword).toBe(false);
      expect(request.command).toBe(clone && ["ssh", "sftp"].includes(protocol.type) ? "clone_ssh_profile" : protocol.command);
      if (clone) {
        expect(request.id || null).not.toBe(protocol.id);
        if (protocol.type !== "smb") expect(request.sourceId).toBe(protocol.id);
      } else expect(request.id).toBe(protocol.id);
      if (protocol.type === "rdp") expect(request.passwordAction).toBe("keep");
      if (["ssh", "sftp"].includes(protocol.type)) {
        expect(request.connectionType).toBe(protocol.type);
        expect(request.port).toBe(2222);
      }
      if (protocol.type === "jumpserver") expect(request.sshProfileId).toBe("form-ssh");
      await returnToLibrary(page, protocol);
      await expect(page.locator("article").filter({ hasText: `${protocol.name} ${clone ? "副本" : "修改"}` })).toHaveCount(1);
      if (clone) await expect(page.locator(`article[data-profile-type="${protocol.type}"] .conn-card__name`).filter({ hasText: new RegExp(`^${protocol.name}$`) })).toHaveCount(1);
    });
  }

  test(`${protocol.title} save failure preserves draft and hides internal details`, async ({ page }) => {
    await openLibrary(page, "&connectionSaveFailure");
    await page.locator(`article[data-profile-type="${protocol.type}"]`).getByRole("button", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(protocol.field, { exact: true }).fill("保留的修改");
    await dialog.getByRole("button", { name: /^(保存连接|保存修改|创建配置)$/ }).click();
    await expect(dialog.getByRole("alert")).toContainText("无法写入连接配置");
    await expect(dialog.getByLabel(protocol.field, { exact: true })).toHaveValue("保留的修改");
    await expect(dialog.getByText("storage_error", { exact: true })).toBeHidden();
    await dialog.getByText("错误详情", { exact: true }).click();
    await expect(dialog.getByText("storage_error", { exact: true })).toBeVisible();
    await expect(dialog).not.toContainText("fixture-secret");
    await expect(dialog.getByRole("button", { name: /^(保存连接|保存修改|创建配置)$/ })).toBeEnabled();
  });
}
