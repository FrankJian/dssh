import { test, expect } from '@playwright/test';

const dialogFor = page => page.getByRole('dialog', { name: '设置', exact: true });
const groups = dialog => dialog.getByRole('radiogroup', { name: '外观设置分组' });
async function openSettings(page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return dialogFor(page);
}
async function category(page, name) {
  const dialog = dialogFor(page);
  const compact = dialog.getByRole('button', { name: '设置分类', exact: true });
  if (await compact.isVisible()) {
    await compact.click();
    await page.getByRole('option', { name, exact: true }).click();
  } else await dialog.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name, exact: true }).click();
}

test('background changes, clearing and invalid values synchronize between real windows', async ({ page, context }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=light&backgroundQA');
  const other = await context.newPage();
  await other.goto('/tests/sidebar/index.html?backgroundQA');
  const first = await openSettings(page);
  const second = await openSettings(other);
  for (const dialog of [first, second]) await groups(dialog).getByRole('radio', { name: '终端背景', exact: true }).check();
  await first.getByRole('slider', { name: '背景不透明度', exact: true }).fill('57');
  await first.getByRole('button', { name: '选择背景图', exact: true }).click();
  await first.getByRole('switch', { name: '背景图磨砂', exact: true }).check();
  await first.getByRole('slider', { name: '背景模糊度', exact: true }).fill('29');
  await expect(second.getByRole('slider', { name: '背景不透明度', exact: true })).toHaveValue('57');
  await expect(second.getByRole('slider', { name: '背景模糊度', exact: true })).toHaveValue('29');
  await expect(second.getByRole('switch', { name: '背景图磨砂', exact: true })).toBeChecked();
  await expect(second.locator('.settings-bg__path')).toHaveText('sample.png');
  await expect.poll(() => other.locator('.appearance-preview').evaluate(node => node.style.getPropertyValue('--preview-image'))).toContain('data:image/svg+xml');
  await second.screenshot({ path: '/tmp/duo-appearance-wallpaper-light.png', animations: 'disabled' });
  await second.getByRole('slider', { name: '背景不透明度', exact: true }).fill('68');
  await expect(first.getByRole('slider', { name: '背景不透明度', exact: true })).toHaveValue('68');
  await page.reload();
  await openSettings(page);
  await expect(dialogFor(page).getByRole('slider', { name: '背景不透明度', exact: true })).toHaveValue('68');
  await second.getByRole('button', { name: '清除', exact: true }).click();
  await expect(dialogFor(page).locator('.settings-bg__path')).toHaveText('未设置图片');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--terminal-bg-image'))).toBe('none');
  await other.evaluate(() => {
    localStorage.setItem('dssh.terminal.bgImage', 'C:\\missing.png');
    localStorage.setItem('dssh.terminal.bgOpacity', 'invalid');
    localStorage.removeItem('dssh.terminal.bgGlassBlur');
  });
  await expect(dialogFor(page).getByText('图片未加载，使用应用背景', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dssh.terminal.bgOpacity'))).toBe('invalid');
  await expect(page.locator('#fixture-error')).toHaveCount(0);
  await expect(other.locator('#fixture-error')).toHaveCount(0);
});

test('one live preview keeps its terminal instance across appearance groups and previews drafts', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=dark&backgroundQA');
  const dialog = await openSettings(page);
  const preview = dialog.getByRole('region', { name: '外观实时预览', exact: true });
  expect(await preview.locator('.xterm-viewport').evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  await preview.locator('.xterm').evaluate(node => { window.previewTerminal = node; });
  await groups(dialog).getByRole('radio', { name: '终端配色', exact: true }).check();
  await expect(dialog.locator('.appearance-preview')).toHaveCount(1);
  await dialog.getByRole('button', { name: '复制并编辑', exact: true }).click();
  const saved = await page.evaluate(() => localStorage.getItem('dssh.terminal.colorSchemes'));
  await dialog.getByRole('textbox', { name: '背景 HEX 色值', exact: true }).fill('#294a44');
  await expect.poll(() => preview.evaluate(node => node.style.getPropertyValue('--preview-solid'))).toBe('#294a44');
  expect(await page.evaluate(() => localStorage.getItem('dssh.terminal.colorSchemes'))).toBe(saved);
  expect(await preview.locator('.xterm').evaluate(node => node === window.previewTerminal)).toBe(true);
  await groups(dialog).getByRole('radio', { name: '终端背景', exact: true }).click();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await dialog.getByRole('slider', { name: '背景不透明度', exact: true }).fill('61');
  await expect.poll(() => preview.evaluate(node => node.style.getPropertyValue('--preview-surface'))).toContain('61%');
  expect(await preview.locator('.xterm').evaluate(node => node === window.previewTerminal)).toBe(true);
  await page.setViewportSize({ width: 490, height: 800 });
  expect(await dialog.locator('.settings-content').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: '/tmp/duo-appearance-preview-dark-narrow.png', animations: 'disabled' });
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('settings restore category and subgroup and compact navigation supports the keyboard', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=light');
  let dialog = await openSettings(page);
  await groups(dialog).getByRole('radio', { name: '终端背景', exact: true }).check();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  dialog = await openSettings(page);
  await expect(groups(dialog).getByRole('radio', { name: '终端背景', exact: true })).toBeChecked();
  await expect(dialog.locator('.settings-window__heading')).toHaveText('设置外观 · 终端背景');
  await category(page, '终端');
  await dialog.getByRole('tab', { name: '渲染与布局', exact: true }).click();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.reload();
  dialog = await openSettings(page);
  await expect(dialog.getByRole('tab', { name: '渲染与布局', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 490, height: 800 });
  const selector = dialog.getByRole('button', { name: '设置分类', exact: true });
  await selector.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(groups(dialog).getByRole('radio', { name: '终端背景', exact: true })).toBeChecked();
  await expect(dialog.getByRole('navigation', { name: '设置分类' })).toBeHidden();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await page.getByRole('combobox', { name: '搜索命令', exact: true }).fill('设置：终端');
  await page.getByRole('option', { name: /设置：终端/ }).click();
  await expect(dialogFor(page).getByRole('tab', { name: '渲染与布局', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('moving the assistant dock animates its geometry and preserves workspace and dock nodes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tests/sidebar/index.html?reset&theme=light&dockQA');
  await page.getByRole('button', { name: '工具箱', exact: true }).click();
  await page.locator('.tools-workspace__item').getByText('JSON 格式化', { exact: true }).click();
  const input = page.locator('.tools-workspace textarea').first();
  await input.fill('{"preserve":true}');
  await page.getByRole('button', { name: 'AI 助手', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'false');
  await page.locator('.right-dock').getByRole('button', { name: '新建会话', exact: true }).click();
  const draft = page.getByRole('textbox', { name: '向 AI 提问', exact: true });
  await draft.fill('保留助手草稿与输入位置');
  await draft.evaluate(node => { window.originalDraft = node; node.setSelectionRange(2, 6); });
  await page.locator('.right-dock .ai-chat').evaluate(node => { window.originalDock = node; });
  const dialog = await openSettings(page);
  await category(page, 'AI');
  await dialog.locator('.ai-settings__behavior > summary').click();
  for (const [name, position] of [['底部', 'bottom'], ['左侧', 'left'], ['右侧', 'right']]) {
    await dialog.getByRole('button', { name: '助手停靠位置', exact: true }).click();
    const option = page.getByRole('option', { name, exact: true });
    await option.evaluate(option => {
      window.dockFrames = [];
      const shell = document.querySelector('.app-shell');
      const capture = () => {
        const rect = document.querySelector('.right-dock').getBoundingClientRect();
        const content = document.querySelector('.workspace-dock__content').getBoundingClientRect();
        window.dockFrames.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height,
          contentWidth: content.width, contentHeight: content.height,
          moving: document.querySelector('.right-dock').getAnimations().some(animation => animation.playState === 'running') });
        if (shell.dataset.dockTransition === 'true') requestAnimationFrame(capture);
      };
      // Start with the actual click, so Playwright actionability waits don't consume the sample.
      option.addEventListener('click', () => {
        capture();
        requestAnimationFrame(capture);
      }, { capture: true, once: true });
    });
    await option.click();
    await expect(page.locator('.app-body')).toHaveClass(new RegExp(`app-body--dock-${position}`));
    await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'false');
    const frames = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(window.dockFrames))));
    expect(new Set(frames.map(rect => `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`)).size).toBeGreaterThan(3);
    const moving = frames.filter(rect => rect.moving);
    expect(moving.length).toBeGreaterThan(2);
    const target = await page.locator('.workspace-dock__content').boundingBox();
    for (const frame of moving) {
      expect(Math.abs(frame.contentWidth - target.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(frame.contentHeight - target.height)).toBeLessThanOrEqual(1);
    }
    expect(Math.max(...moving.map(rect => rect.contentWidth)) - Math.min(...moving.map(rect => rect.contentWidth))).toBeLessThanOrEqual(1);
    expect(Math.max(...moving.map(rect => rect.contentHeight)) - Math.min(...moving.map(rect => rect.contentHeight))).toBeLessThanOrEqual(1);
    expect(await page.locator('.right-dock .ai-chat').evaluate(node => node === window.originalDock)).toBe(true);
    await expect(input).toHaveValue('{"preserve":true}');
    await expect(draft).toHaveValue('保留助手草稿与输入位置');
    expect(await draft.evaluate(node => node === window.originalDraft && node.selectionStart === 2 && node.selectionEnd === 6)).toBe(true);
  }
  for (const name of ['左侧', '底部', '右侧', '左侧', '右侧']) {
    await dialog.getByRole('button', { name: '助手停靠位置', exact: true }).click();
    await page.getByRole('option', { name, exact: true }).click({ force: true });
  }
  await expect(page.locator('.app-shell')).toHaveAttribute('data-dock-transition', 'false');
  await expect(page.locator('.app-body')).toHaveClass(/app-body--dock-right/);
  await expect(dialog.getByRole('button', { name: '助手停靠位置', exact: true })).toBeFocused();
  expect(await page.locator('.right-dock .ai-chat').evaluate(node => node === window.originalDock)).toBe(true);
  await expect(input).toHaveValue('{"preserve":true}');
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  await expect(input).toBeEditable();
  await expect(draft).toBeEditable();
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('background persistence failure preserves the active surface and reports a safe error', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=light');
  const dialog = await openSettings(page);
  await groups(dialog).getByRole('radio', { name: '终端背景', exact: true }).check();
  const opacity = dialog.getByRole('slider', { name: '背景不透明度', exact: true });
  await opacity.fill('72');
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreBackgroundStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(key, value) {
      if (key === 'dssh.terminal.bgOpacity') throw new Error('synthetic private path');
      return original.call(this, key, value);
    };
  });
  await opacity.fill('49');
  await expect(opacity).toHaveValue('72');
  await expect(dialog.getByRole('alert')).toHaveText('无法保存背景设置，当前设置已保留。请重试。');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dssh.terminal.bgOpacity'))).toBe('72');
  await page.evaluate(() => window.restoreBackgroundStorage());
  await opacity.fill('63');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(opacity).toHaveValue('63');
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('hidden and damaged navigation history fall back safely', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=light');
  let dialog = await openSettings(page);
  await groups(dialog).getByRole('radio', { name: '工作区', exact: true }).check();
  await dialog.getByRole('group', { name: '左侧导航栏', exact: true }).getByRole('switch', { name: 'AI 助手', exact: true }).uncheck();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.evaluate(() => localStorage.setItem('dssh.settings.navigation.v1', JSON.stringify({ category: 'ai', appearance: 'app', terminal: 'display' })));
  dialog = await openSettings(page);
  await expect(dialog.getByRole('region', { name: '外观', exact: true })).toBeVisible();
  await expect(dialog.getByRole('navigation').getByRole('button', { name: 'AI', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.evaluate(() => localStorage.setItem('dssh.settings.navigation.v1', '{broken'));
  dialog = await openSettings(page);
  await expect(groups(dialog).getByRole('radio', { name: '应用', exact: true })).toBeChecked();
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});

test('native reduced transparency keeps the preview solid while preserving the saved wallpaper', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&theme=dark&backgroundQA&glassQA');
  const dialog = await openSettings(page);
  await groups(dialog).getByRole('radio', { name: '终端背景', exact: true }).check();
  await dialog.getByRole('button', { name: '选择背景图', exact: true }).click();
  await dialog.getByRole('switch', { name: '背景图磨砂', exact: true }).check();
  await dialog.getByRole('slider', { name: '背景不透明度', exact: true }).fill('51');
  await page.evaluate(() => { window.materialFixture.reduced = true; window.dispatchEvent(new Event('focus')); });
  await expect(page.locator('html')).toHaveAttribute('data-reduced-transparency', 'true');
  await expect(dialog.locator('.appearance-preview__wallpaper')).toBeHidden();
  expect(await dialog.locator('.appearance-preview__terminal').evaluate(node => getComputedStyle(node).backdropFilter)).toBe('none');
  expect(await page.evaluate(() => localStorage.getItem('dssh.terminal.bgImage'))).toBe('C:\\wallpapers\\sample.png');
  await expect(page.locator('#fixture-error')).toHaveCount(0);
});
