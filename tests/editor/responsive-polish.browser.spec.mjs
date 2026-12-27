import { test, expect } from '@playwright/test';

const settingsDialog = page => page.getByRole('dialog', { name: '设置', exact: true });
async function settings(page, query = '') {
  await page.goto(`/tests/sidebar/index.html?reset&theme=dark${query}`);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return settingsDialog(page);
}

test('large terminal fonts keep preview and background controls usable in a short window', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 560 });
  await page.addInitScript(() => localStorage.setItem('dssh.terminal.fontSize', '32'));
  const dialog = await settings(page);
  const preview = dialog.locator('.appearance-preview__body');
  await expect(preview).toBeVisible();
  expect((await preview.boundingBox()).height).toBeLessThanOrEqual(260);
  await expect(preview.locator('.xterm-rows')).toHaveCSS('font-size', '32px');
  const groupWidth = (await dialog.getByRole('radiogroup', { name: '外观设置分组' }).boundingBox()).width;
  expect(Math.abs(groupWidth - (await preview.boundingBox()).width)).toBeLessThanOrEqual(2);
  await expect(preview.locator('.xterm-rows')).toContainText('duo');
  await dialog.getByRole('radio', { name: '终端背景', exact: true }).check();
  await dialog.getByRole('slider', { name: '背景不透明度', exact: true }).fill('67');
  expect(await dialog.locator('.settings-content').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: '/tmp/duo-responsive-font32-short.png', animations: 'disabled' });
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('a moved settings window stays on screen after the host window shrinks', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const dialog = await settings(page);
  const header = await dialog.locator('.settings-window__header').boundingBox();
  await page.mouse.move(header.x + 220, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x + 700, header.y + 180, { steps: 8 });
  await page.mouse.up();
  await page.setViewportSize({ width: 960, height: 640 });
  const close = dialog.getByRole('button', { name: '关闭设置', exact: true });
  await expect.poll(async () => {
    const rect = await close.boundingBox();
    return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 960 && rect.y + rect.height <= 640;
  }).toBe(true);
  await dialog.screenshot({ path: '/tmp/duo-responsive-settings-moved.png', animations: 'disabled' });
  await close.click();
  await expect(dialog).toHaveCount(0);
});

for (const cancel of ['blur', 'pointercancel', 'Escape']) test(`${cancel} cancels dragging and leaves settings usable`, async ({ page }) => {
  const dialog = await settings(page);
  const header = await dialog.locator('.settings-window__header').boundingBox();
  await page.mouse.move(header.x + 220, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x + 240, header.y + 40);
  if (cancel === 'Escape') await page.keyboard.press('Escape');
  else await page.evaluate(cancel => window.dispatchEvent(new Event(cancel)), cancel);
  await expect(dialog).not.toHaveClass(/is-dragging/);
  const position = await dialog.evaluate(node => node.style.transform);
  await page.mouse.move(header.x + 290, header.y + 55);
  expect(await dialog.evaluate(node => node.style.transform)).toBe(position);
  await page.mouse.up();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('native reduced transparency makes real terminal surfaces agree with the appearance preview', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=dark&glassQA&sessionSidebar&shortcutQA&backgroundQA');
  await page.locator('.session-terminal__open').first().click();
  await expect(page.locator('.terminal-view').first()).toBeVisible();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = settingsDialog(page);
  await dialog.getByRole('radio', { name: '终端背景', exact: true }).check();
  await dialog.getByRole('button', { name: '选择背景图', exact: true }).click();
  await dialog.getByRole('switch', { name: '背景图磨砂', exact: true }).check();
  await dialog.getByRole('slider', { name: '背景不透明度', exact: true }).fill('47');
  const terminal = page.locator('.terminal-view').first();
  await expect(terminal).toHaveAttribute('data-wallpaper', 'true');
  await page.evaluate(() => { window.materialFixture.reduced = true; window.dispatchEvent(new Event('focus')); });
  await expect(page.locator('html')).toHaveAttribute('data-reduced-transparency', 'true');
  expect(await terminal.evaluate(node => getComputedStyle(node, '::before').display)).toBe('none');
  const surfaces = await page.locator('.pane-workspace, .terminal-workspace--active').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(surfaces.length).toBeGreaterThan(0);
  expect(surfaces.every(color => /^rgb\(/.test(color))).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('dssh.terminal.bgOpacity'))).toBe('47');
  await page.evaluate(() => { window.materialFixture.reduced = false; window.dispatchEvent(new Event('focus')); });
  await expect(page.locator('html')).toHaveAttribute('data-reduced-transparency', 'false');
  expect(await terminal.evaluate(node => getComputedStyle(node, '::before').display)).toBe('block');
  expect(await page.locator('.pane-workspace, .terminal-workspace--active').first().evaluate(node => getComputedStyle(node).backgroundColor)).toMatch(/^rgba\(/);
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('html')).toHaveAttribute('data-reduced-transparency', 'true');
  expect(await terminal.evaluate(node => getComputedStyle(node, '::before').display)).toBe('none');
  expect(await page.evaluate(() => localStorage.getItem('dssh.terminal.bgOpacity'))).toBe('47');
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});
