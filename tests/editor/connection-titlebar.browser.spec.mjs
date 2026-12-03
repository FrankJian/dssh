import { expect, test } from "@playwright/test";

test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });

test("connections exposes the center of the title bar as a native drag target", async ({ page }) => {
  await page.goto("/tests/sidebar/index.html?reset");
  await page.getByRole("button", { name: "连接管理", exact: true }).click();
  await expect(page.getByRole("heading", { name: "连接管理", exact: true })).toBeVisible();

  const bar = page.locator(".titlebar--mac");
  await expect(bar.locator(".titlebar__workspace")).toHaveCount(0);
  for (const width of [1280, 560]) {
    await page.setViewportSize({ width, height: 800 });
    const target = await bar.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, top + height / 2)
        ?.matches(".titlebar__drag[data-tauri-drag-region]");
    });
    expect(target).toBe(true);
  }

  const create = page.getByRole("button", { name: "新建连接", exact: true }).last();
  await create.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
