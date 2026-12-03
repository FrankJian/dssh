import { expect, test } from "@playwright/test";

test("S3 connection editor groups required fields and preserves failed input", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 490, height: 760 });
  await page.goto("/tests/s3-profile/index.html?theme=light");
  const dialog = page.getByRole("dialog", { name: "新建 S3 配置" });
  await expect(dialog.getByLabel("配置名称")).toBeFocused();
  await dialog.getByLabel("配置名称").fill("合成配置");
  await dialog.getByLabel("Access Key ID", { exact: true }).fill("fixture-access");
  await dialog.getByLabel("Secret Access Key", { exact: true }).fill("fixture-key");
  await expect(dialog.getByLabel("默认存储桶（可选）")).toBeHidden();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("无法保存 S3 配置");
  await expect(dialog.getByText("storage_error", { exact: true })).toBeHidden();
  await dialog.getByRole("alert").locator("summary").click();
  await expect(dialog.getByText("storage_error", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("配置名称")).toHaveValue("合成配置");
  await expect(page.getByText("synthetic private fixture-secret")).toHaveCount(0);
  expect(await dialog.locator(".app-dialog__body").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("s3-profile-narrow-light.png"), animations: "disabled" });
});

test("S3 test failure is folded and insecure transport remains visible", async ({ page }) => {
  await page.goto("/tests/s3-profile/index.html?edit&testFailure");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("switch", { name: "TLS 加密" }).click();
  await expect(dialog.getByText("连接未加密，请仅在可信网络中使用。")).toBeVisible();
  await dialog.getByRole("button", { name: "测试连接", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("S3 连接测试失败");
  await expect(alert.locator("code")).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.locator("code")).toHaveText("s3_auth_error");
  await expect(page.getByText("synthetic private fixture-secret")).toHaveCount(0);
});

test("S3 edit tests current draft with backend credential reference and invalidates prior success", async ({ page }, testInfo) => {
  await page.goto("/tests/s3-profile/index.html?edit&theme=dark&color=%236b72c4");
  const dialog = page.getByRole("dialog", { name: "编辑 S3 配置" });
  await dialog.getByLabel("主机名", { exact: true }).fill("new.example.test");
  await dialog.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "连接成功", exact: true })).toBeVisible();
  const payload = JSON.parse(await page.locator("html").getAttribute("data-s3-test-request"));
  expect(payload.profileId).toBe("s3-fixture");
  expect(payload.request.host).toBe("new.example.test");
  expect(payload.request.secretAccessKey).toBe("");
  await dialog.getByLabel("主机名", { exact: true }).fill("another.example.test");
  await expect(dialog.getByRole("button", { name: "测试连接", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "连接成功", exact: true })).toHaveCount(0);
  await dialog.screenshot({ path: testInfo.outputPath("s3-profile-dark.png"), animations: "disabled" });
});
