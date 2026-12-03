import { expect, test } from "@playwright/test";

for (const [flag, title] of [["remoteReadError", "服务器"], ["localReadError", "本机"], ["remoteHomeError", "服务器"], ["localHomeError", "本机"]]) {
  test(`${flag} can recover through home navigation`, async ({ page }) => {
    await page.goto(`/tests/transfers/index.html?${flag}`);
    await expect(page.getByRole("alert")).toBeVisible();
    const alert = page.getByRole("alert");
    await expect(alert).not.toContainText("fixture-secret");
    await expect(alert.getByText("sftp_error", { exact: true })).toBeHidden();
    await alert.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(alert.getByText("sftp_error", { exact: true })).toBeVisible();
    const pane = page.locator(`.sftp-dual-browser__pane[data-sftp-native-side="${title === "服务器" ? "remote" : "local"}"]`);
    await expect(pane.getByRole("button", { name: "返回主目录", exact: true })).toBeEnabled();
    await pane.getByRole("button", { name: "返回主目录", exact: true }).click();
    await expect(page.getByRole("listbox", { name: `${title}目录内容` }).getByRole("option").first()).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

test("unknown directory errors use a safe fallback code", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 440, height: 820 });
  await page.goto("/tests/transfers/index.html?remoteReadError&unknownReadError&theme=light&color=%236b72c4");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("读取服务器目录失败");
  await alert.locator("summary").click();
  await expect(alert).toContainText("file_directory_read_failed");
  await expect(alert).not.toContainText("fixture-secret");
  await alert.screenshot({ path: testInfo.outputPath("directory-error-expanded.png"), animations: "disabled" });
  await alert.getByRole("button", { name: "关闭错误提示", exact: true }).click();
  await expect(alert).toHaveCount(0);
});

test("asset SFTP initial failure can recover through its authorized home action", async ({ page }) => {
  await page.goto("/tests/transfers/index.html?remoteHomeError&queue");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "返回授权目录", exact: true }).click();
  await expect(page.getByRole("listbox", { name: "服务器目录内容", exact: true }).getByRole("option").first()).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("path resolution failure preserves the current directory", async ({ page }) => {
  await page.goto("/tests/transfers/index.html?pathHomeError&unknownReadError");
  const pane = page.locator('.sftp-dual-browser__pane[data-sftp-native-side="remote"]');
  await pane.getByRole("button", { name: /编辑服务器路径/ }).click();
  const address = pane.getByRole("combobox", { name: "服务器路径", exact: true });
  await address.fill("~/folder");
  await address.press("Enter");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法解析目录路径");
  await alert.locator("summary").click();
  await expect(alert).toContainText("file_path_resolution_failed");
  await expect(alert).not.toContainText("fixture-secret");
  await expect(page.getByRole("navigation", { name: "服务器目录路径", exact: true })).toContainText("remote");
  await expect(page.getByRole("navigation", { name: "服务器目录路径", exact: true })).not.toContainText("folder");
});

for (const failure of [false, true]) {
  test(`late home ${failure ? "error" : "response"} cannot override a newer directory`, async ({ page }) => {
    await page.goto(`/tests/transfers/index.html?slowHome${failure ? "&slowHomeError" : ""}`);
    const pane = page.locator('.sftp-dual-browser__pane[data-sftp-native-side="remote"]');
    await pane.getByRole("button", { name: "返回主目录", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-home-pending", "true");
    await page.getByRole("listbox", { name: "服务器目录内容", exact: true }).getByRole("option", { name: /folder/ }).dblclick();
    const breadcrumbs = page.getByRole("navigation", { name: "服务器目录路径", exact: true });
    await expect(breadcrumbs).toContainText("folder");
    await page.evaluate(async () => {
      window.dispatchEvent(new Event("fixture:release-home"));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(breadcrumbs).toContainText("folder");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

for (const theme of ["light", "dark"]) {
  test(`file workspace stays usable at narrow width (${theme})`, async ({ page }, testInfo) => {
    await page.goto(`/tests/transfers/index.html?theme=${theme}&color=%236b72c4`);
    const workspace = page.getByRole("region", { name: "SFTP 双栏文件管理器", exact: true });
    await expect(page.getByRole("listbox", { name: "服务器目录内容", exact: true }).getByRole("option").first()).toBeVisible();
    for (const width of [1280, 700, 440]) {
      await page.setViewportSize({ width, height: 820 });
      expect(await workspace.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      if (width > 650) {
        const positions = await workspace.locator(".sftp-dual-browser__pane").evaluateAll(panes => panes.map(pane => ({
          path: pane.querySelector(".sftp-dual-browser__path").getBoundingClientRect().top,
          columns: pane.querySelector(".sftp-dual-browser__columns").getBoundingClientRect().top,
        })));
        expect(positions[0]).toEqual(positions[1]);
      }
      await workspace.screenshot({ path: testInfo.outputPath(`file-workspace-${theme}-${width}.png`), animations: "disabled" });
    }
  });
}
