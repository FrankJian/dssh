import { expect, test } from "@playwright/test";

async function about(page, query) {
  await page.goto(`/tests/sidebar/index.html?reset&${query}`);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  const compact = dialog.getByRole("button", { name: "设置分类", exact: true });
  await expect(dialog).toBeVisible();
  if (await compact.isVisible()) {
    await compact.click();
    await page.getByRole("option", { name: "关于", exact: true }).click();
  } else {
    await dialog.getByRole("button", { name: "关于", exact: true }).click();
  }
  return dialog;
}

test("update check failure folds safe endpoint details and allows retry", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 490, height: 800 });
  const dialog = await about(page, "updateFailure&theme=light");
  await dialog.getByRole("button", { name: "检查更新", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("无法检查更新，请检查网络与代理后重试。");
  await expect(alert.locator("code").first()).toBeHidden();
  await alert.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(alert).toContainText("update_check_failed");
  await expect(alert).toContainText("HTTP 503");
  await expect(alert).toContainText("https://github.com/FrankJian/dssh/releases/latest/download/latest.json");
  await expect(page.getByText(/fixture-user|fixture-secret|proxy.invalid/)).toHaveCount(0);
  expect(await dialog.locator(".settings-content").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("update-error-light-narrow.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已是最新版本");
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#fixture-error")).toHaveCount(0);
});

test("update resource is released on recheck and leaving about, including install failure", async ({ page }) => {
  const dialog = await about(page, "updateResource&theme=dark");
  const check = dialog.getByRole("button", { name: "检查更新", exact: true });
  await check.click();
  await expect(dialog.getByText("发现新版本 99.0.0-fixture")).toBeVisible();
  await check.click();
  await expect(page.locator("html")).toHaveAttribute("data-closed-update-resources", "[1]");
  await expect(dialog.getByText("发现新版本 99.0.0-fixture")).toBeVisible();
  await dialog.getByRole("button", { name: "下载并安装", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("更新未能完成，请重新检查更新后重试。");
  await alert.locator("summary").click();
  await expect(alert).toContainText("update_install_failed");
  await expect(page.getByText(/fixture-secret|private\//)).toHaveCount(0);
  await check.click();
  await expect(page.locator("html")).toHaveAttribute("data-closed-update-resources", "[1,2]");
  await expect(dialog.getByText("发现新版本 99.0.0-fixture")).toBeVisible();
  await dialog.getByRole("button", { name: "外观", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-closed-update-resources", "[1,2,3]");
  await expect(page.locator("#fixture-error")).toHaveCount(0);
});
