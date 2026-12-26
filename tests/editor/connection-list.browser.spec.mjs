import { expect, test } from "@playwright/test";

test("mixed connection rows align at wide and narrow sizes", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/sidebar/index.html?reset&connectionList&theme=light");
  await page.getByRole("button", { name: "连接管理", exact: true }).click();
  const list = page.locator(".session-manager__cards.is-list");
  const rows = list.locator("article");
  await expect(rows).toHaveCount(4);
  const measure = () => rows.evaluateAll((items) => items.map((row) => {
    const rect = (selector) => row.querySelector(selector).getBoundingClientRect();
    const { left, right } = row.getBoundingClientRect();
    const columns = [".conn-card__icon", ".conn-card__name", ".conn-card__type", ".conn-card__connect", ".conn-card__edit", ".conn-card__delete"];
    return {
      columns: columns.map((selector) => rect(selector).left),
      primaryWidth: rect(".conn-card__connect").width,
      height: row.getBoundingClientRect().height,
      nameTop: rect(".conn-card__name").top - row.getBoundingClientRect().top,
      fits: columns.every((selector) => rect(selector).left >= left && rect(selector).right <= right),
    };
  }));
  const wide = await measure();
  for (const row of wide) {
    expect(row.columns).toEqual(wide[0].columns);
    expect(row.primaryWidth).toBe(wide[0].primaryWidth);
    expect(row.height).toBe(wide[0].height);
    expect(row.nameTop).toBe(wide[0].nameTop);
    expect(row.fits).toBe(true);
  }
  await list.screenshot({ path: testInfo.outputPath("connection-list.png") });
  const search = page.getByRole("textbox", { name: "搜索连接" });
  await search.fill("构建产物");
  await expect(rows).toHaveCount(1);
  const offsets = await rows.first().evaluate(row => {
    const center = element => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    return [...row.querySelectorAll(".conn-card__icon, .conn-card__title, .conn-card__type, .conn-card__connect, .conn-card__tools")]
      .map(element => Math.abs(center(element) - center(row)));
  });
  expect(offsets).toHaveLength(5);
  expect(Math.max(...offsets)).toBeLessThan(1);
  await page.locator(".session-manager__main").screenshot({ path: testInfo.outputPath("single.png") });
  await page.getByRole("button", { name: "清除搜索" }).click();
  await expect(rows).toHaveCount(4);
  await page.setViewportSize({ width: 2240, height: 1000 });
  const external = await measure();
  for (const row of external) {
    expect(row.columns).toEqual(external[0].columns);
    expect(row.nameTop).toBe(external[0].nameTop);
    expect(row.fits).toBe(true);
  }
  await list.screenshot({ path: testInfo.outputPath("connection-list-wide.png") });

  await page.goto("/tests/sidebar/index.html?reset&connectionList&theme=dark&color=%236b72c4");
  await page.getByRole("button", { name: "连接管理", exact: true }).click();
  await page.getByRole("button", { name: /^收起侧边栏详情/ }).click();
  await page.setViewportSize({ width: 440, height: 800 });
  await expect(rows).toHaveCount(4);
  for (const row of await measure()) expect(row.fits).toBe(true);
  await list.screenshot({ path: testInfo.outputPath("connection-list-narrow-dark.png") });
  const rdp = rows.filter({ hasText: "Windows 测试机" });
  await expect(rdp.getByRole("button", { name: "打开 SFTP" })).toHaveCount(0);
  await expect(rdp.getByText("未验证证书")).toBeVisible();
  await rdp.getByRole("button", { name: "编辑", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
});
