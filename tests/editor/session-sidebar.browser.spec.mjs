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

for (const [theme, width] of [["light", 1280], ["dark", 700]]) {
  test(`sidebar snap restores width and focus, cancels and reverses (${theme})`, async ({page}) => {
    await page.setViewportSize({width, height: 720});
    await page.goto(`/tests/sidebar/index.html?reset&sessionSidebar&sidebarWidth=300&theme=${theme}&color=%236b72c4`);
    const divider = page.getByRole("separator", {name:"调整侧栏宽度"});
    const toggle = page.locator("[data-sidebar-details-toggle]");
    const dock = page.locator(".side-dock");
    await expect(divider).toHaveAttribute("aria-valuenow", "300");
    const box = await divider.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const start = async () => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 200, y, {steps: 6});
      await expect(divider).toHaveAttribute("aria-valuenow", "0");
      await expect(dock).toHaveAttribute("inert", "");
    };
    await start();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(divider).toHaveAttribute("aria-valuenow", "300");
    await expect.poll(() => dock.evaluate(el => el.clientWidth)).toBe(300);
    await start();
    await page.mouse.move(x - 30, y);
    await page.mouse.up();
    await expect(divider).toHaveAttribute("aria-valuenow", "270");
    await page.mouse.move(x - 30, y);
    await page.mouse.down();
    await page.mouse.move(x - 200, y, {steps: 6});
    await page.mouse.up();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(divider).toHaveCount(0);
    await expect.poll(() => dock.evaluate(el => el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("dssh.ssh.panelWidth"))).toBe("270");
    await toggle.press("Enter");
    await expect.poll(() => dock.evaluate(el => el.clientWidth)).toBe(270);
    await expect(divider).toHaveAttribute("aria-valuenow", "270");
  });
}

test("SFTP and S3 snap independently of their saved widths", async ({page}) => {
  await page.addInitScript(() => localStorage.setItem("dssh.s3.panelWidth", "340"));
  await page.goto("/tests/sidebar/index.html?reset&sessionSidebar&sidebarWidth=290");
  const rail = page.getByRole("navigation", {name:"主导航"});
  const divider = page.getByRole("separator", {name:"调整侧栏宽度"});
  const toggle = rail.locator("[data-sidebar-details-toggle]");
  for (const [label, width] of [["SFTP", 290], ["S3 对象浏览器", 340]]) {
    await rail.getByRole("button", {name:label, exact:true}).click();
    await expect(divider).toHaveAttribute("aria-valuenow", String(width));
    await expect.poll(() => page.locator(".side-dock").evaluate(el => el.clientWidth)).toBe(width);
    const box = await divider.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - width + 110, y, {steps: 4});
    await page.mouse.up();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(divider).toHaveAttribute("aria-valuenow", String(width));
  }
});
