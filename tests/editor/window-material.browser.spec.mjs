import { test, expect } from '@playwright/test';
const html = page => page.locator('html');
async function open(page, theme = 'light') {
  await page.goto(`/tests/sidebar/index.html?reset&glassQA&theme=${theme}${theme === 'dark' ? '&color=%237b85c2' : ''}`);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await expect(page.getByRole('region', { name: '液态玻璃', exact: true })).toBeVisible();
  return page.getByRole('radiogroup', { name: '原生玻璃', exact: true });
}

test('material settings persist, synchronize across windows, follow theme and recover from failure', async ({ page, context }) => {
  const choices = await open(page);
  await choices.getByRole('radio', { name: '开启', exact: true }).check();
  await expect(html(page)).toHaveAttribute('data-window-material', 'window');
  await page.getByRole('radiogroup', { name: '玻璃强度' }).getByRole('radio', { name: '通透' }).check();
  const other = await context.newPage(); await open(other);
  await expect(html(other)).toHaveAttribute('data-window-material', 'window');
  await expect(html(other)).toHaveAttribute('data-window-material-intensity', 'high');
  await choices.getByRole('radio', { name: '关闭', exact: true }).check();
  await expect(html(other)).toHaveAttribute('data-window-material', 'off');
  await choices.getByRole('radio', { name: '开启', exact: true }).check();
  await page.getByRole('radiogroup', { name: '应用主题' }).getByRole('radio', { name: '深色', exact: true }).check();
  await expect.poll(() => page.evaluate(() => window.materialFixture.calls.at(-1)?.dark)).toBe(true);
  await page.evaluate(() => { window.materialFixture.fail = true; window.dispatchEvent(new Event('focus')); });
  await expect(html(page)).toHaveAttribute('data-window-material', 'off');
  await expect(page.getByRole('alert')).toContainText('已恢复实色');
  await page.evaluate(() => { window.materialFixture.fail = false; });
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(html(page)).toHaveAttribute('data-window-material', 'window');
  await page.evaluate(() => localStorage.clear());
  await expect(html(other)).toHaveAttribute('data-window-material', 'off');
  await other.close();
});

test('native accessibility and unsupported platforms keep saved choices but show solid fallback', async ({ page }) => {
  const choices = await open(page);
  await choices.getByRole('radio', { name: '开启', exact: true }).check();
  for (const key of ['reduced', 'unsupported']) {
    await page.evaluate(key => { window.materialFixture.reduced = false; window.materialFixture.unsupported = false; window.materialFixture[key] = true; window.dispatchEvent(new Event('focus')); }, key);
    await expect(html(page)).toHaveAttribute('data-window-material', 'off');
    await expect(choices.getByRole('radio', { name: '开启', exact: true })).toBeDisabled();
    await expect(page.getByRole('status')).toContainText(key === 'reduced' ? '减少透明度' : '不支持');
    expect(await page.evaluate(() => localStorage.getItem('dssh.appearance.glassMode'))).toBe('window');
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(html(page)).toHaveAttribute('data-window-material', 'off');
  await page.emulateMedia({ forcedColors: 'none' });
});

for (const theme of ['light', 'dark']) test(`glass visual matrix keeps controls readable and content clear (${theme})`, async ({ page }) => {
  const choices = await open(page, theme);
  await choices.getByRole('radio', { name: '开启', exact: true }).check();
  for (const width of [1280, 620]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole('radio', { name: '通透' }).check();
    await page.screenshot({ path: `/tmp/duo-glass-${theme}-${width}.png`, animations: 'disabled' });
    const control = choices.getByRole('radio', { name: '开启', exact: true });
    await control.focus(); await expect(control).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow).toBe(false);
  }
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.screenshot({ path: `/tmp/duo-glass-workspace-${theme}.png`, animations: 'disabled' });
  expect(await page.locator('.main-column__content').evaluate(el => getComputedStyle(el).backdropFilter)).toBe('none');
  await page.evaluate(() => { window.materialFixture.expanded = true; });
  // Exercise the same native resize event consumed by the production hook.
  await page.evaluate(async () => { const { emit } = await import('/node_modules/@tauri-apps/api/event.js'); await emit('tauri://resize', { width: 1280, height: 800 }); });
  await expect(html(page)).toHaveAttribute('data-window-expanded', 'true');
  expect(await page.locator('.app-shell').evaluate(el => getComputedStyle(el).borderRadius)).toBe('0px');
});

test('native backdrop cannot wash dark chrome grey beside an unchanged terminal', async ({ page }) => {
  await page.goto('/tests/sidebar/index.html?reset&glassQA&sessionSidebar&theme=dark');
  await page.locator('.session-terminal__open').first().click();
  await expect(page.locator('.xterm-screen').first()).toBeVisible();
  const terminalBefore = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return { background: root.getPropertyValue('--terminal-bg'), surface: root.getPropertyValue('--terminal-surface') };
  });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('radio', { name: '开启', exact: true }).check();
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  for (const [theme, color] of [['dark', null], ['dark', '#7b85c2'], ['light', null]]) {
    await page.evaluate(async ({ theme, color }) => {
      const { appPaletteTokens } = await import('/src/theme/appPalette.ts');
      const root = document.documentElement;
      root.dataset.theme = theme;
      const tokens = appPaletteTokens(color ?? '#84c6ae', theme);
      // Match the production palette boundary, including a complete reset.
      for (const name of Object.keys(tokens)) root.style.removeProperty(name);
      if (color) for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    }, { theme, color });
    await expect(html(page)).toHaveAttribute('data-window-material', 'window');
    for (const intensity of ['low', 'medium', 'high']) {
      await page.evaluate(async intensity => (await import('/src/theme/useWindowMaterial.ts')).setGlassPreferences({ intensity }), intensity);
      const samples = [];
      for (const backdrop of ['#ffffff', '#000000']) {
        // Simulate the native material beneath transparent WebView content.
        await html(page).evaluate((el, value) => { el.style.background = value; }, backdrop);
        const bytes = [...await page.screenshot({ animations: 'disabled' })];
        samples.push(await page.evaluate(async bytes => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
          const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0); bitmap.close();
          return [[22, 680], [140, 680], [640, 16]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
        }, bytes));
        if (intensity === 'high' && backdrop === '#ffffff') await page.screenshot({ path: `/tmp/duo-glass-harmony-${theme}-${color ? 'custom' : 'default'}.png`, animations: 'disabled' });
      }
      for (let surface = 0; surface < 3; surface++) {
        const bright = samples[0][surface], dim = samples[1][surface];
        expect(Math.max(...bright.map((value, index) => Math.abs(value - dim[index])))).toBeLessThan(22);
        if (theme === 'dark') expect(Math.max(...bright)).toBeLessThan(80);
        else expect(Math.min(...dim)).toBeGreaterThan(180);
      }
    }
    expect(await page.locator('.terminal-stage').first().evaluate(el => getComputedStyle(el).backdropFilter)).toBe('none');
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--terminal-bg'))).toBe(terminalBefore.background);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--terminal-surface'))).toBe(terminalBefore.surface);
});
