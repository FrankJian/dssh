import { expect, test } from "@playwright/test";

const directory = page => page.getByRole("navigation", { name: "授权资产目录" });

test("refresh reloads the first directory page instead of retaining stale earlier pages", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html");
  await expect(directory(page).getByRole("button", { name: "目录 01", exact: true })).toBeVisible();
  await directory(page).getByRole("button", { name: "加载更多目录", exact: true }).click();
  await expect(directory(page).getByRole("button", { name: "目录 51", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(directory(page).getByRole("button", { name: "更新目录 01", exact: true })).toBeVisible();
  await expect(directory(page).getByRole("button", { name: "目录 51", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.jumpserverFixture.nodes)).toEqual([0, 50, 0]);
});

test("a pending next directory page cannot be skipped by repeated clicks", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html?slowNodes");
  const more = directory(page).getByRole("button", { name: "加载更多目录", exact: true });
  await more.click();
  await expect(more).toBeDisabled();
  expect(await page.evaluate(() => window.jumpserverFixture.nodes)).toEqual([0, 50]);
  await page.evaluate(() => window.dispatchEvent(new Event("fixture:release-nodes")));
  await expect(directory(page).getByRole("button", { name: "目录 51", exact: true })).toBeVisible();
});

for (const [flag, retry, code] of [["nodeError", "重试加载目录", "jumpserver_network"], ["assetError", "重试加载资产", "jumpserver_network"], ["accountError", "重试加载账号", "jumpserver_network"]]) {
  test(`${flag} offers folded safe diagnostics and a contextual retry`, async ({ page }) => {
    await page.goto(`/tests/jumpserver/index.html?${flag}`);
    if (flag === "accountError") await page.getByRole("button", { name: "选择 应用服务器", exact: true }).click();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("无法连接 JumpServer");
    await expect(alert.getByText(code, { exact: true })).toBeHidden();
    await alert.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(alert.getByText(code, { exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("fixture-secret");
    await expect(page.locator("body")).not.toContainText("internal.invalid");
    const before = await page.evaluate(() => ({ ...window.jumpserverFixture }));
    await alert.getByRole("button", { name: retry, exact: true }).click();
    await expect(alert).toHaveCount(0);
    if (flag !== "assetError") expect(await page.evaluate(() => window.jumpserverFixture.assets)).toBe(before.assets);
    if (flag === "accountError") await expect(page.getByRole("button", { name: "连接终端", exact: true })).toBeEnabled();
  });
}

for (const theme of ["light", "dark"]) {
  test(`workspace actions fit narrow and wide layouts (${theme})`, async ({ page }, testInfo) => {
    await page.goto(`/tests/jumpserver/index.html?theme=${theme}`);
    await expect(page.getByRole("button", { name: "选择 应用服务器", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "连接 停用服务器", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "选择 应用服务器", exact: true }).click();
    await expect(page.getByRole("button", { name: "连接终端", exact: true })).toBeEnabled();
    for (const width of [1280, 440]) {
      await page.setViewportSize({ width, height: 760 });
      const workspace = page.getByRole("region", { name: "JumpServer 资产工作台" });
      expect(await workspace.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      expect(await workspace.locator(".jumpserver-asset").evaluateAll(cards => cards.every(card => card.getBoundingClientRect().right - card.querySelector(".conn-card__connect").getBoundingClientRect().right <= 24))).toBe(true);
      expect(await workspace.locator(".jumpserver-asset").evaluateAll(cards => cards.every(card => {
        const head = card.querySelector(".conn-card__head").getBoundingClientRect();
        const action = card.querySelector(".conn-card__actions").getBoundingClientRect();
        return Math.abs(head.top + head.height / 2 - action.top - action.height / 2) <= 1;
      }))).toBe(true);
      await workspace.screenshot({ path: testInfo.outputPath(`jumpserver-${theme}-${width}.png`), animations: "disabled" });
    }
    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "退出 JumpServer", exact: true });
    await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
    await dialog.screenshot({ path: testInfo.outputPath(`jumpserver-logout-${theme}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeFocused();
    expect(await page.evaluate(() => window.jumpserverFixture.terminals)).toBe(0);
  });
}

test("OTP failure shows reviewed diagnostics and a later login retains the asset workspace", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html?login");
  await page.getByRole("button", { name: "登录并加载资产", exact: true }).click();
  const otp = page.getByLabel("OTP 验证码");
  await otp.fill("123456");
  await page.getByRole("button", { name: "验证并登录", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("验证码不正确或已过期");
  await expect(otp).toHaveValue("");
  await expect(alert.getByText("jumpserver_otp_invalid", { exact: true })).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.getByText("jumpserver_otp_invalid", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("fixture-secret");
  await otp.fill("123456");
  await page.getByRole("button", { name: "验证并登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "选择 应用服务器", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("unknown login errors never display their raw message", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html?login&unknownLoginError");
  await page.getByRole("button", { name: "登录并加载资产", exact: true }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("登录未完成");
  await alert.locator("summary").click();
  await expect(alert).toContainText("jumpserver_login_failed");
  await expect(page.locator("body")).not.toContainText("fixture-secret");
});

test("logout failures remain visible inside the confirmation dialog", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html?logoutError");
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "退出 JumpServer", exact: true });
  await dialog.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("无法连接 JumpServer");
  await expect(dialog.getByRole("button", { name: "退出登录", exact: true })).toBeEnabled();
  await expect(dialog).not.toContainText("fixture-secret");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("terminal failures preserve asset and account selection", async ({ page }) => {
  await page.goto("/tests/jumpserver/index.html");
  await page.getByRole("button", { name: "选择 应用服务器", exact: true }).click();
  const connect = page.getByRole("button", { name: "连接终端", exact: true });
  await expect(connect).toBeEnabled();
  await connect.click();
  await expect(page.getByRole("alert")).toContainText("无法连接 JumpServer");
  await expect(connect).toBeEnabled();
  await expect(page.getByRole("combobox", { name: "资产授权账号", exact: true })).toHaveValue("fixture-root");
  expect(await page.evaluate(() => window.jumpserverFixture.accounts)).toBe(1);
});
