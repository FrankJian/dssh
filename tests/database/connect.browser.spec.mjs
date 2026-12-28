import { test, expect } from "@playwright/test";

const calls = (page, name) => page.evaluate(name =>
  window.databaseFixture.calls.filter(call => call.command === name).length, name);

test("a failed temporary connection stays actionable in the password dialog", async ({ page }) => {
  await page.setViewportSize({ width: 510, height: 560 });
  await page.goto("/tests/database/index.html?rejectFirstOpen=1&theme=light");
  await page.getByRole("button", { name: "连接", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("本次密码");
  await expect(input).toBeFocused();
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  expect(await calls(page, "database_open_session")).toBe(0);
  await input.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("合成连接认证失败");
  await expect(input).toBeFocused();
  await input.fill("fixture-only");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
  expect(await calls(page, "database_open_session")).toBe(2);
  expect(await calls(page, "database_save_profile")).toBe(0);
});

test("a window restore burst requests only one workspace snapshot", async ({ page }) => {
  await page.goto("/tests/database/index.html");
  await expect(page.getByRole("button", { name: "连接", exact: true }).first()).toBeVisible();
  await page.evaluate(() => {
    window.databaseFixture.calls.length = 0;
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pageshow"));
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  await expect.poll(() => calls(page, "database_list_sessions")).toBe(1);
  for (const name of ["database_list_profiles", "list_ssh_profiles", "database_list_capabilities"]) {
    expect(await calls(page, name)).toBe(1);
  }
});

test("an empty search cannot connect a hidden profile and narrow actions stay visible", async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 650 });
  await page.goto("/tests/database/index.html?theme=light");
  const details = page.getByRole("region", { name: "连接详情" });
  const connect = details.getByRole("button", { name: "连接", exact: true });
  await expect(connect).toBeEnabled();
  expect(await details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "搜索连接或对象", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索连接或对象", exact: true }).fill("absent-profile");
  await expect(connect).toHaveCount(0);
  await details.getByRole("button", { name: "清空搜索" }).click();
  await expect(connect).toBeEnabled();
  expect(await calls(page, "database_open_session")).toBe(0);
});

test("the schema picker scrolls inside a short window", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 280 });
  await page.goto("/tests/database/index.html?savedPassword=1&engine=mysql&mysqlSchemas=1");
  await page.getByRole("button", { name: "连接", exact: true }).first().click();
  const trigger = page.getByRole("button", { name: "选择显示的数据库，当前显示 1/5" });
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "选择显示的数据库" });
  await expect(picker).toBeVisible();
  await expect.poll(() => picker.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(280);
  await picker.getByRole("checkbox").last().click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(page.locator(".database-tree-connection-count").first()).toBeFocused();
});

test("connection form fits schema and clears obsolete credential feedback", async ({ page }) => {
  await page.goto("/tests/database/index.html?connectionTestFail=1");
  await page.getByRole("button", { name: "新建连接", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  for (const width of [950,680,380]) {
    await page.setViewportSize({ width, height: 650 });
    await expect.poll(() => dialog.getByLabel("Schema").evaluate(node => node.clientWidth)).toBeGreaterThan(150);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await dialog.getByRole("button", { name: "测试连接" }).click();
  await expect(dialog.getByRole("alert")).toContainText("合成连接测试失败");
  await dialog.getByRole("button", { name: "密码保存方式" }).click();
  await page.getByRole("option", { name: "保存新密码到系统凭据库" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByLabel("新密码", { exact: true })).toBeVisible();
});
