import { test, expect } from "@playwright/test";

for (const [theme, width] of [["light", 1080], ["dark", 420]]) {
  test(`lock keeps keyboard focus and clears rejected input (${theme})`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 660 });
    await page.goto(`/tests/sidebar/index.html?lockQA&theme=${theme}&color=%23347983`);
    const dialog = page.locator("dialog.app-lock-screen");
    const input = dialog.locator("input");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("button[type=submit]")).toBeDisabled();
    await input.fill("fixture");
    await dialog.getByRole("button", { name: "显示密码" }).click();
    await expect(input).toHaveAttribute("type", "text");
    await input.press("Enter");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("type", "password");
    await expect(input).toBeFocused();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("retry.png") });
    await input.fill("fixture");
    await input.press("Enter");
    await expect(dialog).toHaveCount(0);
  });
}
