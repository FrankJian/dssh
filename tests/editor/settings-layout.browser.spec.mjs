import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`settings categories fit wide and narrow layouts (${theme})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/sidebar/index.html?reset&theme=${theme}&color=%236b72c4`);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    const categories = dialog.getByRole("navigation", { name: "设置分类" });
    await expect(categories.getByRole("button")).toHaveCount(9);
    const names = await categories.getByRole("button").allTextContents();
    for (const width of [1280, 490]) {
      await page.setViewportSize({ width, height: 800 });
      for (const name of names) {
        if (width > 620) await categories.getByRole("button", { name: name.trim(), exact: true }).click();
        else {
          await dialog.getByRole("button", { name: "设置分类", exact: true }).click();
          await page.getByRole("option", { name: name.trim(), exact: true }).click();
        }
        await expect(dialog.locator(".settings-content > section")).toBeVisible();
        expect(await dialog.locator(".settings-content > section").evaluate(node => getComputedStyle(node).animationDuration)).toBe("0.18s");
        expect(await dialog.locator(".settings-content").evaluate(node => node.scrollWidth <= node.clientWidth + 1), `${name} at ${width}`).toBe(true);
        await dialog.screenshot({ path: testInfo.outputPath(`${width}-${name.trim()}.png`), animations: "disabled" });
      }
    }
    await dialog.getByRole("button", { name: "关闭设置", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#fixture-error")).toHaveCount(0);
  });
}

test("background picker failure is readable and preserves current setting", async ({ page }) => {
  await page.goto("/tests/sidebar/index.html?reset&backgroundPickerError");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await dialog.getByRole("radiogroup", { name: "外观设置分组" }).getByRole("radio", { name: "终端背景", exact: true }).check();
  const path = dialog.locator(".settings-bg__path");
  const original = await path.textContent();
  await dialog.getByRole("button", { name: "选择背景图", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("无法打开图片选择窗口，请重试。");
  await expect(alert.locator("code")).toBeHidden();
  await alert.locator("summary").click();
  await expect(alert.locator("code")).toHaveText("background_picker_failed");
  await expect(path).toHaveText(original);
  await expect(page.getByText(/fixture-secret|internal\/path/)).toHaveCount(0);
  await expect(page.locator("#fixture-error")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "选择背景图", exact: true })).toBeEnabled();
});


for(const width of [960,1100,1440]) {
  test(`terminal color controls fit packaged window width ${width}`,async({page})=>{
    await page.setViewportSize({width,height:800});
    await page.goto('/tests/sidebar/index.html?reset&theme=light');
    await page.getByRole('button',{name:'设置',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'设置',exact:true});
    await dialog.getByRole('radiogroup',{name:'外观设置分组'}).getByRole('radio',{name:'终端配色',exact:true}).check();
    const controls=dialog.locator('.terminal-color-settings__controls');
    const preview=dialog.locator('.appearance-preview');
    await expect(controls).toBeVisible();
    const a=await controls.boundingBox(),b=await preview.boundingBox();
    expect(a.y).toBeGreaterThanOrEqual(b.y+b.height-1);
    expect(await dialog.locator('.settings-content').evaluate(n=>n.scrollWidth<=n.clientWidth+1)).toBe(true);
    expect(a.width).toBeGreaterThan(300);
  });
}
