import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`session toolbar stays on one row at minimum sidebar width (${theme})`, async ({ page }, testInfo) => {
    await page.goto(`/tests/sidebar/index.html?reset&sessionSidebar&connectionList&sidebarWidth=220&theme=${theme}&color=%236b72c4`);
    const sidebar = page.getByRole("complementary", { name: "会话", exact: true });
    const actions = sidebar.getByRole("group", { name: "开发服务器 的快捷操作" });
    const connectionNavigation = sidebar.getByRole("navigation", { name: "连接导航" });
    const recentConnection = connectionNavigation.getByRole("button", { name: /连接 开发服务器/ });
    const allConnections = connectionNavigation.getByRole("button", { name: "全部连接" });
    await expect(actions.getByRole("button")).toHaveCount(5);
    await expect(recentConnection).toBeVisible();
    await expect(allConnections).toBeVisible();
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
      const navigationGeometry = await connectionNavigation.evaluate(element => {
        const buttons = [...element.querySelectorAll("button")].map(button => button.getBoundingClientRect());
        const icons = [...element.querySelectorAll(".session-sidebar__nav-icon")].map(icon => icon.getBoundingClientRect());
        return {
          aligned: buttons.every(button => Math.abs(button.left - buttons[0].left) < 1 && Math.abs(button.right - buttons[0].right) < 1),
          iconSizes: icons.map(icon => [icon.width, icon.height]),
          overflow: element.scrollWidth > element.clientWidth + 1,
        };
      });
      expect(navigationGeometry.aligned).toBe(true);
      expect(navigationGeometry.iconSizes.every(([width, height]) => width === 28 && height === 28)).toBe(true);
      expect(navigationGeometry.overflow).toBe(false);
    }
    await actions.getByRole("button", { name: "文件列表", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(actions.getByRole("button", { name: "关闭会话", exact: true })).toBeFocused();
    await recentConnection.focus();
    await page.keyboard.press("Tab");
    await expect(allConnections).toBeFocused();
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
  const hierarchy = await sidebar.evaluate(element => {
    const tools = element.querySelector(".session-node__tools").getBoundingClientRect();
    const terminals = [...element.querySelectorAll(".session-terminal")].map(node => node.getBoundingClientRect());
    const failure = element.querySelector(".session-failure").getBoundingClientRect();
    const activeHost = element.querySelector('.session-node--terminal[data-active="true"] .session-node__disclosure');
    const toolsStyle = getComputedStyle(element.querySelector(".session-node__tools"));
    const hostStyle = getComputedStyle(activeHost);
    return {
      aligned: terminals.every(row => Math.abs(row.left - tools.left) < 1 && Math.abs(row.right - tools.right) < 1),
      failureAligned: Math.abs(failure.left - tools.left) < 1 && Math.abs(failure.right - tools.right) < 1,
      toolsSurfaceVisible: toolsStyle.backgroundColor !== "rgba(0, 0, 0, 0)",
      hostSurfaceVisible: hostStyle.backgroundColor !== "rgba(0, 0, 0, 0)",
      terminalHeights: terminals.map(row => row.height),
      sidebarOverflow: element.scrollWidth > element.clientWidth + 1,
    };
  });
  expect(hierarchy.aligned).toBe(true);
  expect(hierarchy.failureAligned).toBe(true);
  expect(hierarchy.toolsSurfaceVisible).toBe(true);
  expect(hierarchy.hostSurfaceVisible).toBe(true);
  expect(hierarchy.terminalHeights.every(height => height >= 36)).toBe(true);
  expect(hierarchy.sidebarOverflow).toBe(false);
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
