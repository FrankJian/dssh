import { test, expect } from '@playwright/test';

const group = dialog => dialog.getByRole('radiogroup', { name: '外观设置分组' });
async function settings(page, theme = 'light') {
  await page.goto(`/tests/sidebar/index.html?reset&theme=${theme}&color=%236b8b80`);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return page.getByRole('dialog', { name: '设置', exact: true });
}

for (const theme of ['light', 'dark']) test(`appearance has one editing location and fits all groups: ${theme}`, async ({ page }) => {
  const dialog = await settings(page, theme);
  for (const width of [1280, 490]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ['应用', '终端配色', '终端背景', '工作区']) {
      await group(dialog).getByRole('radio', { name, exact: true }).check();
      await expect(dialog.locator('.appearance-settings__panel:not([hidden])')).toBeVisible();
      expect(await dialog.locator('.settings-content').evaluate(n => n.scrollWidth <= n.clientWidth + 1), `${name} ${width}`).toBe(true);
      await dialog.screenshot({ path: `/tmp/duo-design-${theme}-${width}-${name}.png`, animations: 'disabled' });
    }
  }
  await group(dialog).getByRole('radio', { name: '终端背景', exact: true }).check();
  const opacity = dialog.getByRole('slider', { name: '背景不透明度', exact: true });
  await opacity.fill('74');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dssh.terminal.bgOpacity'))).toBe('74');
  await dialog.getByRole('button', { name: '设置分类', exact: true }).click();
  await page.getByRole('option', { name: '终端', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '终端配色方案', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('slider', { name: '背景不透明度', exact: true })).toHaveCount(0);
  await dialog.getByRole('tab', { name: '渲染与布局', exact: true }).click();
  const gpu = dialog.getByRole('switch', { name: 'GPU 加速' });
  await expect(gpu).toBeVisible();
  await expect(gpu).not.toBeChecked();
  await gpu.press('Space');
  await expect(gpu).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dssh.terminal.gpuAcceleration'))).toBe('true');
  await expect(dialog.getByRole('slider', { name: '终端下边距' })).toBeVisible();
  await expect(page.locator('#fixture-error')).toHaveCount(0);

  const reopened = await settings(page, theme);
  await reopened.getByRole('button', { name: '设置分类', exact: true }).click();
  await page.getByRole('option', { name: '终端', exact: true }).click();
  await reopened.getByRole('tab', { name: '渲染与布局', exact: true }).click();
  await expect(reopened.getByRole('switch', { name: 'GPU 加速' })).toBeChecked();
});

test('appearance group navigation protects unsaved terminal colors', async ({ page }) => {
  const dialog = await settings(page);
  await group(dialog).getByRole('radio', { name: '终端配色', exact: true }).check();
  await dialog.getByRole('button', { name: '复制并编辑', exact: true }).click();
  await dialog.locator('.terminal-color-editor input').first().fill('保留草稿');
  await group(dialog).getByRole('radio', { name: '终端背景', exact: true }).click();
  await expect(page.getByText('尚未保存的配色修改将被丢弃。')).toBeVisible();
  await page.getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(dialog.locator('.terminal-color-editor input').first()).toHaveValue('保留草稿');
  await group(dialog).getByRole('radio', { name: '终端背景', exact: true }).click();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(dialog.getByRole('slider', { name: '背景不透明度', exact: true })).toBeVisible();
  await group(dialog).getByRole('radio', { name: '终端配色', exact: true }).check();
  await expect(dialog.locator('.terminal-color-editor')).toHaveCount(0);
});

test('assistant transition keeps tool orientation until the dock settles and survives rapid reversal', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/tests/sidebar/index.html?reset&theme=light');
  await page.getByRole('button', { name: '工具箱', exact: true }).click();
  await page.locator('.tools-workspace__item').getByText('JSON 格式化', { exact: true }).click();
  const workspace = page.locator('.tools-workspace');
  await expect(workspace.locator('textarea').first()).toBeVisible();
  const stacked = await workspace.getAttribute('data-stacked');
  await page.getByRole('button', { name: 'AI 助手', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'true');
  expect(await workspace.getAttribute('data-stacked')).toBe(stacked);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'false');
  await expect(workspace).toHaveAttribute('data-stacked', 'true');
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'AI 助手', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'false');
  await expect(workspace.locator('textarea').first()).toBeEditable();
  expect(await page.locator('.main-column').evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  await expect(page.locator('#fixture-error')).toHaveCount(0);
  await page.screenshot({ path: '/tmp/duo-design-tools.png', animations: 'disabled' });
});
