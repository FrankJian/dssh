import { test, expect } from '@playwright/test';

for (const theme of ['light', 'dark']) {
  test(`all tool pages fit and expose their final control: ${theme}`, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/tests/sidebar/index.html?reset&theme=${theme}`);
    await page.getByRole('button', { name: '工具箱', exact: true }).click();
    const items = page.locator('.tools-workspace__item');
    await expect(items.nth(30)).toBeAttached();
    const labels = await items.allTextContents();
    expect(labels.length).toBeGreaterThan(30);
    const active = page.locator('.tools-workspace__page:not([hidden])');
    for (const label of labels) {
      await test.step(label, async () => {
        await page.setViewportSize({ width: 1100, height: 720 });
        await page.locator('.tools-workspace__item').getByText(label, { exact: true }).click();
        await expect(active.locator('.tool-loading')).toHaveCount(0, { timeout: 15_000 });
        await expect(active.locator('input, textarea, button, select, canvas, output, table').first()).toBeAttached({ timeout: 15_000 });
        await expect(active.getByRole('alert')).toHaveCount(0);
        for (const width of [1100, 960]) {
          await page.setViewportSize({ width, height: width === 960 ? 640 : 720 });
          const overflow = await page.locator('.tools-workspace__body').evaluate(node => node.scrollWidth - node.clientWidth);
          expect.soft(overflow, `${label} at ${width}: horizontal page overflow`).toBeLessThanOrEqual(1);
          const finalControl = active.locator('button:visible, input:visible, textarea:visible, select:visible, summary:visible').last();
          if (await finalControl.count()) {
            await finalControl.scrollIntoViewIfNeeded();
            await expect.soft(finalControl, `${label} at ${width}: last control`).toBeInViewport();
            expect.soft(await finalControl.evaluate(node => {
              const r = node.getBoundingClientRect();
              const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
              return Boolean(top && (node.contains(top) || top.contains(node)));
            }), `${label} at ${width}: last control is not covered`).toBe(true);
          }
        }
        if (['文本转 PNG', '代码转图片', 'Linux 命令速查', 'Emoji 选择器'].includes(label)) {
          await page.screenshot({ path: testInfo.outputPath(`${theme}-${labels.indexOf(label)}.png`) });
        }
      });
    }
    console.log(`Rendered ${labels.length} tool pages in ${theme}, 1100x720 and 960x640`);
  });
}
