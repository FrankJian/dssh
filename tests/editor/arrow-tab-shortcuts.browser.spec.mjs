import { test, expect } from '@playwright/test';

const strip = page => page.getByRole('tablist', { name: '工作区标签', exact: true });
const tabs = page => strip(page).getByRole('tab');
const activeId = page => strip(page).locator('[aria-selected="true"]').getAttribute('data-tab-id');
async function ready(page) {
  await page.goto('/tests/sidebar/index.html?reset&sessionSidebar&connectionList&shortcutQA&color=%236b72c4');
  await expect(tabs(page)).toHaveCount(2);
}

for (const mac of [true, false]) test.describe(mac ? 'Mac Control tabs' : 'Windows Control tabs', () => {
  test.use({ userAgent: mac ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  test('reselecting a mounted terminal restores input focus without recreating it', async ({ page }) => {
    await ready(page);
    const terminal = page.locator('.terminal-view textarea');
    await expect(terminal).toBeAttached();
    await terminal.evaluate(node => { window.retainedTerminalInput = node; });
    await page.getByRole('button', { name:'设置', exact:true }).focus();
    await tabs(page).first().click();
    await expect(terminal).toBeFocused();
    expect(await terminal.evaluate(node => node === window.retainedTerminalInput)).toBe(true);
    expect(await activeId(page)).toBe('ssh-ready');
    expect(await page.evaluate(() => window.shortcutFixture.writes)).toEqual([]);
  });
  test('switches in the real workbench and focuses destination terminal', async ({ page }) => {
    await ready(page);
    const ids = await tabs(page).evaluateAll(items => items.map(item => item.dataset.tabId));
    await tabs(page).first().click();
    await tabs(page).first().focus();
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await expect.poll(() => activeId(page)).toBe(ids.at(-1));
    await expect(page.locator('.terminal-view textarea')).toBeFocused();
    await page.keyboard.press('Control+Shift+ArrowRight');
    await expect.poll(() => activeId(page)).toBe(ids[0]);
    await expect(page.locator('.terminal-view textarea')).toBeFocused();
    await expect(page.locator('#fixture-error')).toHaveCount(0);
  });
});

for (const mac of [true, false]) test.describe(mac ? 'Mac tab integration' : 'Windows tab integration', () => {
  test.use({ userAgent: mac ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  test('terminal shortcuts do not write escapes and input, menus, composition and repeats stay protected', async ({ page }) => {
    await ready(page);
    await tabs(page).first().click();
    const terminal = page.locator('.terminal-view textarea');
    await expect(terminal).toBeFocused();
    await page.keyboard.type('echo');
    await expect.poll(() => page.evaluate(() => window.shortcutFixture.writes.length)).toBe(4);
    const before = await page.evaluate(() => window.shortcutFixture.writes);
    await page.keyboard.press('Control+Shift+ArrowRight');
    await expect.poll(() => activeId(page)).toBe('ssh-failed');
    expect(await page.evaluate(() => window.shortcutFixture.writes)).toEqual(before);
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await expect.poll(() => activeId(page)).toBe('ssh-ready');
    expect(await page.evaluate(() => window.shortcutFixture.writes)).toEqual(before);
    await tabs(page).first().focus();
    for (const field of ['repeat', 'isComposing']) {
      await tabs(page).first().dispatchEvent('keydown', { key:'ArrowRight', ctrlKey:true, shiftKey:true, [field]:true });
      expect(await activeId(page)).toBe('ssh-ready');
    }
    await tabs(page).first().click({ button:'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Control+Shift+ArrowRight');
    expect(await activeId(page)).toBe('ssh-ready');
    await page.keyboard.press('Escape');
    // Real editable input keeps its caret movement and text rather than switching tabs.
    await page.getByRole('button', { name:'打开浏览器', exact:true }).click();
    await expect(tabs(page)).toHaveCount(3);
    const browserId = await activeId(page);
    const address = page.getByRole('textbox', { name:'网页地址' });
    await address.fill('https://example.test/path');
    await address.press('End');
    const end = await address.evaluate(el => el.selectionStart);
    await address.press('Control+Shift+ArrowLeft');
    expect(await activeId(page)).toBe(browserId);
    await expect(address).toHaveValue('https://example.test/path');
    if (!mac) expect(await address.evaluate(el => el.selectionStart)).toBeLessThan(end);
    await expect(page.locator('#fixture-error')).toHaveCount(0);
  });

  test('mixed tabs follow manual order, wrap, reveal overflow and leave other windows alone', async ({ page, context }) => {
    await ready(page);
    await page.getByRole('button', { name:'打开 SFTP', exact:true }).click();
    await expect(tabs(page)).toHaveCount(3);
    await page.getByRole('button', { name:'打开文本编辑器', exact:true }).click();
    await expect(tabs(page)).toHaveCount(4);
    await page.getByRole('button', { name:'打开浏览器', exact:true }).click();
    await expect(tabs(page)).toHaveCount(5);
    const source = await tabs(page).first().boundingBox();
    const target = await tabs(page).last().boundingBox();
    await page.mouse.move(source.x + 40, source.y + source.height/2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width*.75, target.y + target.height/2, {steps:10});
    await page.mouse.up();
    await expect(tabs(page).last()).toHaveAttribute('data-tab-id','ssh-ready');
    const ids = await tabs(page).evaluateAll(items => items.map(item => item.dataset.tabId));
    const other = await context.newPage(); await ready(other);
    await other.getByRole('button', { name:'打开浏览器', exact:true }).click();
    const otherActive = await activeId(other);
    await page.bringToFront(); await page.setViewportSize({width:490,height:720});
    // Focus a chrome button so text-entry protection does not intercept the action.
    await tabs(page).last().click();
    for (const id of ids) {
      await page.getByRole('button', { name:'设置', exact:true }).focus();
      await page.keyboard.press('Control+Shift+ArrowRight');
      await expect.poll(() => activeId(page)).toBe(id);
      await expect.poll(() => strip(page).locator('[aria-selected="true"]').evaluate(el => {
        const r=el.getBoundingClientRect(), p=el.closest('.tab-strip').getBoundingClientRect();
        return Math.min(r.right,p.right)-Math.max(r.left,p.left) >= Math.min(r.width,p.width)-8;
      })).toBe(true);
    }
    expect(await activeId(other)).toBe(otherActive);
    await other.close();
    // Monaco remains in charge of its own Control+arrow input.
    await strip(page).locator('[data-tab-id^="editor:"]').click();
    await page.getByRole('button', { name:'新建文本文件', exact:true }).click();
    await page.locator('.monaco-editor').click({position:{x:100,y:35}});
    await expect.poll(() => page.locator('.monaco-editor').evaluate(el => el.contains(document.activeElement))).toBe(true);
    const editorId = await activeId(page);
    await page.keyboard.type('alpha beta');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    expect(await activeId(page)).toBe(editorId);
    await expect(page.locator('.monaco-editor')).toContainText('alpha beta');
    await expect(page.locator('#fixture-error')).toHaveCount(0);
  });

  test('settings record Control, show conflicts and restore defaults across themes and sizes', async ({ page }, testInfo) => {
    await ready(page);
    await page.getByRole('button', {name:'设置',exact:true}).click();
    const dialog=page.getByRole('dialog', {name:'设置',exact:true});
    await dialog.getByRole('button', {name:'快捷键',exact:true}).click();
    const next=dialog.getByRole('button',{name:/^修改快捷键：下一个标签，/});
    const previous=dialog.getByRole('button',{name:/^修改快捷键：上一个标签，/});
    const search=dialog.getByRole('searchbox',{name:'搜索快捷键'});
    await expect(dialog.locator('.shortcut-group')).toHaveCount(6);
    await expect(dialog.locator('.shortcut-reset')).toHaveCount(0);
    await search.fill('数据库');
    await expect(dialog.locator('.shortcut-row')).toHaveCount(6);
    await search.fill('保存 SQL');
    await expect(dialog.locator('.shortcut-row')).toHaveCount(1);
    await search.fill(mac ? '⌃⇧→' : 'ctrl+shift+→');
    await expect(next).toBeVisible();
    await search.fill('不存在的操作');
    await expect(dialog.getByRole('status')).toHaveText('没有匹配的快捷键');
    await search.clear();
    await expect(next.locator('kbd')).toHaveText([mac?'⌃':'Ctrl',mac?'⇧':'Shift','→']);
    const active = await activeId(page);
    await next.focus(); await page.keyboard.press('Control+Shift+ArrowRight');
    expect(await activeId(page)).toBe(active);
    await next.click(); await page.keyboard.press('Control+Shift+ArrowLeft');
    await expect(dialog.getByRole('status')).toContainText('上一个标签');
    expect(await activeId(page)).toBe(active);
    await expect(next.locator('kbd')).toHaveText([mac?'⌃':'Ctrl',mac?'⇧':'Shift','→']);
    await next.click(); await page.keyboard.press('Control+Alt+y');
    await expect(next.locator('kbd')).toHaveText([mac?'⌃':'Ctrl',mac?'⌥':'Alt','Y']);
    await dialog.getByRole('button',{name:'关闭设置',exact:true}).click();
    await page.getByRole('button',{name:'设置',exact:true}).focus();
    await page.keyboard.press('Control+Alt+y');
    expect(await activeId(page)).not.toBe(active);
    await page.reload();
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await dialog.getByRole('button',{name:'快捷键',exact:true}).click();
    await expect(next.locator('kbd')).toHaveText([mac?'⌃':'Ctrl',mac?'⌥':'Alt','Y']);
    await dialog.getByRole('button',{name:'恢复默认快捷键：下一个标签',exact:true}).click();
    await expect(dialog.locator('.shortcut-reset')).toHaveCount(0);
    await expect(next.locator('kbd')).toHaveText([mac?'⌃':'Ctrl',mac?'⇧':'Shift','→']);
    for (const theme of ['light','dark']) for (const width of [1280,490]) {
      await page.setViewportSize({width,height:800});
      await page.evaluate(theme => { document.documentElement.dataset.theme=theme; },theme);
      await previous.focus();
      await expect(previous).toBeFocused();
      const rows = dialog.locator('.shortcut-group__rows').first();
      expect(await rows.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(width===490?1:2);
      await search.focus();
      await dialog.locator('.settings-content').evaluate(el=>el.scrollTop=0);
      expect(await dialog.locator('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
      await dialog.screenshot({path:testInfo.outputPath(`control-${mac?'mac':'win'}-${theme}-${width}.png`),animations:'disabled'});
    }
    await expect(page.locator('#fixture-error')).toHaveCount(0);
  });
});

test('a single tab stays active and the application lock disables tab shortcuts', async ({page}) => {
  await page.goto('/tests/sidebar/index.html?reset&sessionSidebar&connectionList&shortcutQA&shortcutSingle');
  await expect(tabs(page)).toHaveCount(1);
  await tabs(page).first().focus();
  await page.keyboard.press('Control+Shift+ArrowRight');
  expect(await activeId(page)).toBe('ssh-ready');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  expect(await activeId(page)).toBe('ssh-ready');
  await ready(page);
  await tabs(page).first().click();
  const id=await activeId(page);
  await page.evaluate(async () => {
    const {emit}=await import('/node_modules/@tauri-apps/api/event.js');
    await emit('app://lock-state', {locked:true,settings:{enabled:true,hasPassword:true,autoLockEnabled:false,timeoutMinutes:15}});
  });
  await expect(page.locator('.app-lock-screen')).toBeVisible();
  await page.keyboard.press('Control+Shift+ArrowRight');
  expect(await page.locator('.tab-strip [aria-selected="true"]').getAttribute('data-tab-id')).toBe(id);
});
