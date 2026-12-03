import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`session toolbar stays on one row at minimum sidebar width (${theme})`, async ({ page }, testInfo) => {
    await page.goto(`/tests/sidebar/index.html?reset&sessionSidebar&connectionList&sidebarWidth=220&theme=${theme}&color=%236b72c4`);
    const sidebar = page.getByRole("complementary", { name: "会话", exact: true });
    const actions = sidebar.getByRole("group", { name: "开发服务器 的快捷操作" });
    await expect(actions.getByRole("button")).toHaveCount(5);
    for (const viewport of [1280, 660]) {
      await page.setViewportSize({ width: viewport, height: 720 });
      const geometry = await actions.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, buttons: [...element.querySelectorAll("button")].map(button => {
          const rect = button.getBoundingClientRect();
          return { top: rect.top, left: rect.left, right: rect.right, width: rect.width };
        }) };
      });
      expect(new Set(geometry.buttons.map(button => button.top)).size).toBe(1);
      for (const [index, button] of geometry.buttons.entries()) {
        expect(button.width).toBeGreaterThanOrEqual(24);
        expect(button.left).toBeGreaterThanOrEqual(geometry.left);
        expect(button.right).toBeLessThanOrEqual(geometry.right + 1);
        if (index) expect(button.left).toBeGreaterThanOrEqual(geometry.buttons[index - 1].right);
      }
      // A failed SSH session alongside asset SFTP can expose a sixth shortcut.
      const crowded = await actions.evaluate(element => {
        const extra = element.querySelector("button").cloneNode(true);
        element.prepend(extra);
        const bounds = element.getBoundingClientRect();
        const buttons = [...element.querySelectorAll("button")].map(button => {
          const rect = button.getBoundingClientRect();
          return { top: rect.top, right: rect.right, width: rect.width };
        });
        extra.remove();
        return { right: bounds.right, buttons };
      });
      expect(new Set(crowded.buttons.map(button => button.top)).size).toBe(1);
      for (const button of crowded.buttons) {
        expect(button.width).toBeGreaterThanOrEqual(24);
        expect(button.right).toBeLessThanOrEqual(crowded.right + 1);
      }
    }
    await actions.getByRole("button", { name: "文件列表", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(actions.getByRole("button", { name: "关闭会话", exact: true })).toBeFocused();
    await sidebar.screenshot({ path: testInfo.outputPath(`session-toolbar-${theme}.png`) });
  });
}

test("session actions are compact and failed SSH sessions offer optional details", async ({ page }, testInfo) => {
  await page.goto("/tests/sidebar/index.html?reset&sessionSidebar&connectionList&theme=dark&color=%236b72c4");
  const sidebar = page.getByRole("complementary", { name: "会话", exact: true });
  const actions = sidebar.getByRole("group", { name: "开发服务器 的快捷操作" });
  await expect(actions.getByRole("button", { name: "新建终端" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "打开 SFTP" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "关闭会话" })).toBeVisible();
  await expect(actions).toHaveText("");
  await sidebar.screenshot({ path: testInfo.outputPath("session-sidebar.png") });
  const notice = sidebar.locator(".session-failure");
  await expect(notice).toContainText("SSH 认证失败");
  await expect(notice.getByText("ssh_authentication")).toBeHidden();
  await notice.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(notice.getByText("ssh_authentication")).toBeVisible();
  await expect(notice).toContainText("服务器未接受当前认证信息");
  await page.setViewportSize({ width: 660, height: 720 });
  expect(await actions.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});
