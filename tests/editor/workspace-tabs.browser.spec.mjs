import { test, expect } from '@playwright/test';
const tabs = page => page.getByRole('tablist', { name: '工作区标签' }).getByRole('tab');
const tab = (page, id) => page.locator(`[data-tab-id="${id}"]`);
const order = page => tabs(page).evaluateAll(items => items.map(item => item.dataset.tabId));
const open = async page => { await page.goto('/tests/editor/workspace-tabs.html'); await expect(tabs(page)).toHaveCount(4); };

test('hover reveals a complete close icon at the scroll edge without manually nudging the strip', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 300 }); await open(page);
  for (const id of ['browser', 'A1', 'editor', 'browser']) {
    await tab(page, id).focus(); await tab(page, id).press('Enter');
    const bounds = await tab(page, id).boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const close = tab(page, id).getByRole('button', { name: '关闭', exact: true });
    await expect(close).toBeVisible();
    await expect.poll(() => close.evaluate(el => {
      const badge = el.getBoundingClientRect();
      const viewport = el.closest('.tab-strip').getBoundingClientRect();
      return badge.left >= viewport.left - .5 && badge.right <= viewport.right + .5;
    })).toBe(true);
    if (id === 'editor') await page.screenshot({ path: '/tmp/duo-workspace-tabs-close-edge-dark.png', animations: 'disabled' });
  }
});

test('hover supplies only the few missing edge pixels and leaves substantially clipped tabs in place', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 300 }); await open(page);
  await page.waitForTimeout(200);
  for (const width of [120, 150, 240]) {
    await page.evaluate(async width => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(width), width);
    if (width === 150) await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; window.tabFixture.palette('#db923d'); });
    await expect.poll(() => tab(page, 'browser').evaluate(el => el.offsetWidth)).toBe(width);
    for (const clippedPixels of [0, 0.5, 1, 12]) {
      await page.mouse.move(100, 150);
      const before = await tab(page, 'browser').evaluate((el, clippedPixels) => {
        const strip = el.closest('.tab-strip');
        strip.scrollLeft += el.getBoundingClientRect().right - strip.getBoundingClientRect().right - clippedPixels;
        return strip.scrollLeft;
      }, clippedPixels);
      const bounds = await tab(page, 'browser').boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      const close = tab(page, 'browser').locator('.tab__close');
      if (clippedPixels < 2) {
        await expect(close).toBeVisible();
        await expect.poll(() => close.evaluate(el => el.getBoundingClientRect().right <= el.closest('.tab-strip').getBoundingClientRect().right + .5)).toBe(true);
        const after = await page.locator('.tab-strip').evaluate(el => el.scrollLeft);
        expect(after - before).toBeGreaterThanOrEqual(0);
        expect(after - before).toBeLessThanOrEqual(6);
        if (width === 150 && clippedPixels === 1) await page.screenshot({ path: '/tmp/duo-workspace-tabs-close-edge-light.png', animations: 'disabled' });
      } else {
        await expect(close).toBeHidden();
        expect(await page.locator('.tab-strip').evaluate(el => el.scrollLeft)).toBe(before);
      }
    }
  }
});

test('connection grouping only appears while a connection has multiple terminal tabs', async ({ page }) => {
  await open(page);
  const groups = page.locator('[data-connection-group]');
  const expectPlain = async () => {
    await expect(groups).toHaveCount(0);
    await expect(page.locator('.tab--connection-start')).toHaveCount(0);
    expect(await tabs(page).evaluateAll(items => items.every(el => getComputedStyle(el).marginLeft === '0px'))).toBe(true);
  };
  await expectPlain();
  await tab(page, 'B1').click();
  await page.getByRole('textbox', { name: '保留的工作区内容' }).fill('grouping keeps this content');
  await move(page, 'B1', 'browser', 'after');
  await expectPlain();
  const plainOrder = await order(page);
  for (const phase of ['plain', 'grouped', 'restored']) {
    if (phase === 'grouped') {
      await page.setViewportSize({ width: 1280, height: 300 });
      await page.evaluate(() => window.tabFixture.add('A'));
      await expect(groups).toHaveCount(2);
      await move(page, 'A2', 'browser', 'after');
      await expect(page.locator('[data-connection-group="ssh:A"]')).toHaveCount(2);
    } else if (phase === 'restored') {
      await page.evaluate(() => window.tabFixture.close(['A2']));
      await expectPlain();
      expect(await order(page)).toEqual(plainOrder);
    }
    for (const [theme, width] of [['dark', 1280], ['light', 490]]) {
      await page.setViewportSize({ width, height: 300 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; window.tabFixture.palette(theme === 'light' ? '#db923d' : null); }, theme);
      await tab(page, 'A1').focus();
      await page.screenshot({ path: `/tmp/duo-workspace-tabs-conditional-${phase}-${theme}.png`, animations: 'disabled' });
    }
  }
  await expect(tab(page, 'B1')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: '保留的工作区内容' })).toHaveValue('grouping keeps this content');
});

test('close control keeps a right gutter so long labels truncate before the icon', async ({ page }) => {
  await open(page);
  await tab(page, 'A1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
  await page.getByRole('textbox', { name: '标签名称' }).fill('staging-observability-archive-01.example.test');
  await page.getByRole('textbox', { name: '标签名称' }).press('Enter');
  for (const [theme, width] of [['dark', 1280], ['light', 490]]) {
    await page.setViewportSize({ width, height: 300 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; window.tabFixture.palette(theme === 'light' ? '#db923d' : null); }, theme);
    await tab(page, 'A1').hover();
    await expect(tab(page, 'A1').locator('.tab__title')).toHaveClass(/is-overflowing/);
    const layout = await tab(page, 'A1').evaluate(el => {
      const title = el.querySelector('.tab__title');
      const icon = el.querySelector('.tab__kind-icon').getBoundingClientRect();
      const label = title.getBoundingClientRect();
      const close = el.querySelector('.tab__close').getBoundingClientRect();
      const tabBounds = el.getBoundingClientRect();
      return { width: tabBounds.width, clipped: title.scrollWidth > title.clientWidth,
        separated: icon.right <= label.left && label.right <= close.left,
        closeSize: [close.width, close.height], insideTab: close.right <= tabBounds.right };
    });
    expect(layout).toEqual({ width: 150, clipped: true, separated: true, closeSize: [28, 28], insideTab: true });
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-overflow-${theme}.png` });
  }
});

test('IP address labels show the complete address while ordinary tabs keep the configured width', async ({ page }) => {
  await open(page);
  const rename = async (id, title) => {
    await tab(page, id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
    const input = page.getByRole('textbox', { name: '标签名称' });
    await input.fill(title);
    await input.press('Enter');
    await expect(page.getByRole('textbox', { name: '标签名称' })).toHaveCount(0);
  };
  const measure = id => tab(page, id).evaluate(el => {
    const title = el.querySelector('.tab__title');
    const text = el.querySelector('.tab__title-text');
    const range = document.createRange();
    range.selectNodeContents(text);
    const glyph = range.getBoundingClientRect();
    const label = title.getBoundingClientRect();
    const icon = el.querySelector('.tab__kind-icon').getBoundingClientRect();
    const close = el.querySelector('.tab__close').getBoundingClientRect();
    const bounds = el.getBoundingClientRect();
    return {
      width: bounds.width,
      glyphWidth: glyph.width,
      glyphFits: glyph.left >= label.left - 0.5 && glyph.right <= label.right + 0.5,
      overflowing: title.classList.contains('is-overflowing'),
      separated: icon.right <= label.left && label.right <= close.left,
      closeSize: [close.width, close.height],
      closeRight: bounds.right - close.right,
    };
  });

  for (const title of ['118.31.169.7', '255.255.255.255', 'SFTP · 118.31.169.7', '2001:db8:85a3::8a2e:370:7334']) {
    await rename('A1', title);
    await expect(tab(page, 'A1')).toHaveClass(/tab--address/);
    const expanded = await measure('A1');
    expect(expanded.glyphFits).toBe(true);
    expect(expanded.glyphWidth).toBeGreaterThan(68);
    expect(expanded.overflowing).toBe(false);
    expect(expanded.separated).toBe(true);
    expect(expanded.closeSize).toEqual([28, 28]);
    expect(expanded.closeRight).toBeCloseTo(5, 2);
    expect(expanded.width).toBeGreaterThan(150);
    for (const id of ['B1', 'editor', 'browser']) expect((await tab(page, id).boundingBox()).width).toBe(150);
  }

  await rename('A1', '118.31.169.169');
  // System font metrics vary across platforms. Verify expansion and the
  // actual text bounds instead of assuming a fixed width for the digits.
  const address = await measure('A1');
  const naturalWidth = address.width;
  expect(naturalWidth).toBeGreaterThan(150);
  expect(address.glyphFits && address.separated && !address.overflowing).toBe(true);

  // Editing keeps the expanded width so the input does not resize the strip.
  await tab(page, 'A1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
  expect((await tab(page, 'A1').boundingBox()).width).toBeCloseTo(naturalWidth, 1);
  expect(await tab(page, 'A1').locator('.tab__rename').evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(68);
  await page.getByRole('textbox', { name: '标签名称' }).press('Escape');
  expect((await tab(page, 'A1').boundingBox()).width).toBeCloseTo(naturalWidth, 1);

  // Variable widths still reorder normally and retain the expanded label afterwards.
  await move(page, 'A1', 'browser', 'after');
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
  expect((await measure('A1')).width).toBeCloseTo(naturalWidth, 1);
  await move(page, 'A1', 'B1', 'before');
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);

  // The configured width remains a floor: larger settings widen every tab,
  // and smaller settings keep the complete address intact.
  await page.evaluate(async () => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(240));
  await expect.poll(() => tabs(page).evaluateAll(items => items.map(el => el.getBoundingClientRect().width))).toEqual([240, 240, 240, 240]);
  await page.evaluate(async () => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(120));
  await expect.poll(() => tab(page, 'B1').evaluate(el => el.getBoundingClientRect().width)).toBe(120);
  await expect.poll(async () => (await measure('A1')).width).toBeCloseTo(naturalWidth, 1);
  await page.evaluate(async () => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(150));

  // A grouped connection background still encloses an expanded address tab.
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect(tabs(page)).toHaveCount(5);
  await expect.poll(async () => {
    const [first, second, background] = await Promise.all([
      tab(page, 'A1').boundingBox(),
      tab(page, 'A2').boundingBox(),
      page.locator('[data-connection-group="ssh:A"]').boundingBox(),
    ]);
    return Math.max(Math.abs(background.x - first.x + 2), Math.abs(background.x + background.width - second.x - second.width - 2));
  }).toBeLessThan(1);

  for (const [theme, width] of [['dark', 1280], ['light', 490]]) {
    await page.setViewportSize({ width, height: 300 });
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      window.tabFixture.palette(theme === 'light' ? '#db923d' : null);
    }, theme);
    await page.mouse.move(200, 200);
    const before = await measure('A1');
    await tab(page, 'A1').hover();
    await expect(tab(page, 'A1').locator('.tab__close')).toHaveCSS('opacity', '1');
    expect(await measure('A1')).toEqual(before);
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-ip-full-${theme}.png`, animations: 'disabled' });
    await page.mouse.move(200, 200);
  }
});

test('width settings apply across windows, persist, validate drafts and restore defaults', async ({ page, context }) => {
  await open(page);
  const settingsPage = await context.newPage();
  await settingsPage.goto('/tests/sidebar/index.html?color=%23db923d');
  await settingsPage.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = settingsPage.getByRole('dialog', { name: '设置', exact: true });
  await dialog.getByRole('radiogroup', { name: '外观设置分组' }).getByRole('radio', { name: '工作区', exact: true }).check();
  const input = dialog.getByRole('spinbutton', { name: '标签宽度', exact: true });
  const reset = dialog.getByRole('button', { name: '恢复默认标签宽度（150px）', exact: true });
  await expect(input).toHaveValue('150');
  await expect(reset).toBeDisabled();
  await input.fill('240'); await input.press('Enter');
  await expect.poll(() => tabs(page).evaluateAll(items => items.map(el => el.offsetWidth))).toEqual([240, 240, 240, 240]);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dssh.workspace.tabWidth'))).toBe('240');
  await input.fill('999'); await input.press('Enter');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert')).toContainText('120～320');
  await expect(input).toHaveValue('999');
  expect(await tab(page, 'A1').evaluate(el => el.offsetWidth)).toBe(240);
  await input.press('Escape');
  await expect(input).toHaveValue('240');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await settingsPage.reload();
  await settingsPage.getByRole('button', { name: '设置', exact: true }).click();
  await expect(input).toHaveValue('240');
  await page.reload(); await expect(tabs(page)).toHaveCount(4);
  await expect.poll(() => tab(page, 'A1').evaluate(el => el.offsetWidth)).toBe(240);
  for (const [theme, width] of [['dark', 1280], ['light', 490]]) {
    await settingsPage.setViewportSize({ width, height: 800 });
    await settingsPage.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await input.focus();
    expect(await dialog.locator('.settings-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const heading = await dialog.getByRole('heading', { name: '工作区标签', exact: true }).boundingBox();
    const resetBounds = await reset.boundingBox();
    expect(Math.abs(heading.y + heading.height / 2 - resetBounds.y - resetBounds.height / 2)).toBeLessThan(1);
    await dialog.screenshot({ path: `/tmp/duo-workspace-tabs-width-settings-${theme}.png`, animations: 'disabled' });
  }
  await reset.click();
  await expect(input).toHaveValue('150');
  await expect.poll(() => tab(page, 'A1').evaluate(el => el.offsetWidth)).toBe(150);
  await settingsPage.close();
});

test('custom widths retain drag geometry and a width update cancels an in-flight drag', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 500 }); await open(page);
  await page.evaluate(async () => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(320));
  await expect.poll(() => tabs(page).evaluateAll(items => items.map(el => el.offsetWidth))).toEqual([320, 320, 320, 320]);
  const original = await order(page);
  const bounds = await tab(page, 'A1').boundingBox();
  await start(page, 'A1'); await page.mouse.move(bounds.x + 60, bounds.y + bounds.height / 2);
  await expect(tab(page, 'A1')).toHaveCSS('position', 'absolute');
  await page.evaluate(async () => (await import('/src/settings/workspaceTabWidthStore.ts')).setWorkspaceTabWidth(120));
  await expect(page.locator('.is-dragging, .tab-strip__drag-space')).toHaveCount(0);
  await page.mouse.up();
  expect(await order(page)).toEqual(original);
  await expect.poll(() => tabs(page).evaluateAll(items => items.map(el => el.offsetWidth))).toEqual([120, 120, 120, 120]);
  await move(page, 'A1', 'browser', 'after');
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
});

// Exercise the same pointer path in Chromium/WebKit; no HTML drag events are needed.
async function start(page, source) {
  await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length)).toBe(0);
  const bounds = await tab(page, source).boundingBox();
  await tab(page, source).evaluate(el => el.addEventListener('pointerdown', event => { window.tabPointerId = event.pointerId; }, { once: true }));
  await page.mouse.move(bounds.x + 40, bounds.y + bounds.height / 2);
  await page.mouse.down();
}
async function hover(page, target, side = 'before', drop = false) {
  const bounds = await tab(page, target).boundingBox();
  await page.mouse.move(bounds.x + bounds.width * (side === 'before' ? .25 : .75), bounds.y + bounds.height / 2, { steps: 5 });
  if (drop) await page.mouse.up();
}
async function move(page, source, target, side) { await start(page, source); await hover(page, target, side, true); await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length)).toBe(0); }

test('new siblings insert together, segment boundaries follow user order and equal names stay distinct', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect.poll(() => order(page)).toEqual(['A1', 'A2', 'B1', 'editor', 'browser']);
  await expect(tab(page, 'A2')).not.toHaveClass(/tab--connection-start/);
  await expect(tab(page, 'B1')).toHaveClass(/tab--connection-start/);
  await expect(tab(page, 'editor')).toHaveClass(/tab--connection-start/);
  await expect(tab(page, 'browser')).not.toHaveClass(/tab--connection-start/);
  await expect(tab(page, 'A1')).toHaveAttribute('title', /server · A@example.test:22/);
  await expect(tab(page, 'B1')).toHaveAccessibleName(/server · B@example.test:22/);
  await move(page, 'B1', 'A2', 'before');
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'A2', 'editor', 'browser']);
  await expect(tab(page, 'A2')).toHaveClass(/tab--connection-start/);
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'A2', 'A3', 'editor', 'browser']);
  for (const width of await tabs(page).evaluateAll(items => items.map(item => item.getBoundingClientRect().width))) expect(width).toBeCloseTo(150, 2);
});

test('before/after feedback and first/last moves preserve active tab, focus and content', async ({ page }) => {
  await open(page);
  await tab(page, 'A1').focus();
  await page.getByRole('textbox', { name: '保留的工作区内容' }).fill('keep draft');
  await tab(page, 'A1').focus();
  await start(page, 'A1'); await hover(page, 'browser', 'after');
  await expect(tab(page, 'browser')).toHaveAttribute('data-drop-side', 'after');
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await hover(page, 'browser', 'after', true);
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
  await expect(tab(page, 'A1')).toBeFocused();
  await expect(tab(page, 'A1')).toHaveAttribute('aria-selected', 'true');
  await move(page, 'A1', 'B1', 'before');
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await tab(page, 'A1').click();
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await expect(page.getByRole('textbox', { name: '保留的工作区内容' })).toHaveValue('keep draft');
  await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
});

test('real browser mouse drag reorders a tab', async ({ page }) => {
  await open(page);
  await tab(page, 'A1').dragTo(tab(page, 'browser'), { targetPosition: { x: 90, y: 12 } });
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
});

test('release coordinates determine the drop when the final pointer move is missing', async ({ page }) => {
  await open(page);
  const source = await tab(page, 'A1').boundingBox();
  await start(page, 'A1');
  await page.mouse.move(source.x + 52, source.y + source.height / 2);
  await expect(tab(page, 'A1')).toHaveClass(/is-dragging/);
  const destination = await tab(page, 'browser').boundingBox();
  await tab(page, 'A1').evaluate((element, destination) => {
    element.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: window.tabPointerId,
      clientX: destination.x + 110, clientY: destination.y + destination.height / 2,
    }));
  }, destination);
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
});

test('cancel, outside drop, deleted source and foreign data clean up without reordering', async ({ page }) => {
  await open(page);
  await start(page, 'A1'); await hover(page, 'B1', 'after'); await page.keyboard.press('Escape');
  await hover(page, 'B1', 'after', true);
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await start(page, 'A1'); await hover(page, 'B1');
  await page.mouse.move(200, 160); await page.mouse.up();
  await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
  await start(page, 'A1'); await hover(page, 'B1');
  await page.evaluate(() => window.tabFixture.close(['A1']));
  await page.mouse.up();
  await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
  expect(await order(page)).toEqual(['B1', 'editor', 'browser']);
  await tab(page, 'B1').evaluate(el => {
    const dataTransfer = new DataTransfer(); dataTransfer.setData('text/plain', 'browser');
    for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  });
  expect(await order(page)).toEqual(['B1', 'editor', 'browser']);
});

test('overflow edge scroll exposes hidden targets and cancellation and unmount stop it', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 500 }); await open(page);
  await page.evaluate(() => { for (let i = 0; i < 10; i++) window.tabFixture.add('B'); });
  await start(page, 'A1');
  const viewport = await page.locator('.tab-strip').boundingBox();
  await page.mouse.move(viewport.x + viewport.width - 2, viewport.y + viewport.height / 2, { steps: 5 });
  await expect.poll(() => page.locator('.tab-strip').evaluate(el => el.scrollLeft)).toBeGreaterThan(150);
  await page.keyboard.press('Escape'); await page.mouse.up();
  const stopped = await page.locator('.tab-strip').evaluate(el => el.scrollLeft);
  await page.waitForTimeout(100);
  expect(await page.locator('.tab-strip').evaluate(el => el.scrollLeft)).toBe(stopped);
  await page.locator('.tab-strip').evaluate(el => { el.scrollLeft = 0; });
  await start(page, 'A1');
  await page.locator('.tab-strip').evaluate(el => { window.oldStrip = el; });
  await page.mouse.move(viewport.x + viewport.width - 2, viewport.y + viewport.height / 2, { steps: 5 });
  await page.evaluate(() => window.tabFixture.unmount());
  await page.mouse.up();
  const removed = await page.evaluate(() => window.oldStrip.scrollLeft);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.oldStrip.scrollLeft)).toBe(removed);
});

test('entry and settle motion runs once and repeated output or selection does not replay it', async ({ page }) => {
  await open(page);
  await page.getByRole('textbox', { name: '保留的工作区内容' }).fill('persistent content');
  const report = await page.evaluate(async () => {
    const animations = [], original = Element.prototype.animate;
    Element.prototype.animate = function(frames, options) { animations.push({ id: this.dataset.tabId, frames, options }); return original.call(this, frames, options); };
    window.animationReport = animations;
    window.tabFixture.add('A');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return animations;
  });
  expect(report.find(item => item.id === 'A2').frames[0].opacity).toBe(0);
  expect(report.find(item => item.id === 'B1').options.duration).toBe(150);
  await page.waitForTimeout(180);
  const count = await page.evaluate(() => window.animationReport.length);
  await page.evaluate(() => window.tabFixture.redraw()); await tab(page, 'B1').click();
  await page.waitForTimeout(180);
  expect(await page.evaluate(() => window.animationReport.length)).toBe(count);
  await page.evaluate(() => { window.tabFixture.add('A'); window.tabFixture.add('A'); });
  await move(page, 'B1', 'browser', 'after');
  await page.waitForTimeout(200);
  expect(await tabs(page).evaluateAll(items => items.every(el => getComputedStyle(el).transform === 'none'))).toBe(true);
  await expect(page.getByRole('textbox', { name: '保留的工作区内容' })).toHaveValue('persistent content');
});

test('visual matrix keeps shared group surfaces, focus, scroll and action space across themes and widths', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect(tabs(page)).toHaveCount(5);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  for (const [theme, color] of [['dark', null], ['light', null], ['dark', '#9873d2'], ['light', '#db923d']]) {
    await page.evaluate(({ theme, color }) => { document.documentElement.dataset.theme = theme; window.tabFixture.palette(color); }, { theme, color });
    for (const width of [1280, 490]) {
      await page.setViewportSize({ width, height: 300 });
      await tab(page, 'A1').focus();
      await expect(tab(page, 'A1')).toBeFocused();
      const layout = await page.evaluate(() => {
        const strip = document.querySelector('.workspace-tabs').getBoundingClientRect();
        const action = document.querySelector('[aria-label="新建终端"]').getBoundingClientRect();
        const group = getComputedStyle(document.querySelector('[data-connection-group="ssh:A"]'));
        return { widths: [...document.querySelectorAll('[data-tab-id]')].map(el => el.getBoundingClientRect().width), actionGap: action.left - strip.right, group: [group.borderRadius, group.backgroundColor, group.boxShadow, group.pointerEvents], overflow: document.documentElement.scrollWidth > innerWidth, reduced: matchMedia('(prefers-reduced-transparency: reduce)').matches };
      });
      for (const width of layout.widths) expect(width).toBeCloseTo(150, 2);
      expect(layout.actionGap).toBeGreaterThanOrEqual(23);
      expect(layout.overflow).toBe(false); expect(layout.reduced).toBe(true);
      expect(layout.group[0]).toBe('10px'); expect(layout.group[1]).not.toBe('rgba(0, 0, 0, 0)');
      expect(layout.group[2]).toBe('none'); expect(layout.group[3]).toBe('none');
      if (width === 490) await expect(page.getByRole('button', { name: '向右滚动标签', exact: true })).toBeVisible();
      await expect(page.locator('header.titlebar')).toHaveCount(1);
      await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).length)).toBe(0);
      await page.waitForTimeout(100);
      await page.screenshot({ animations: 'disabled', path: `/tmp/duo-workspace-tabs-${theme}-${color ? 'custom' : 'default'}-${width}.png` });
    }
  }
  await start(page, 'A1'); await hover(page, 'B1', 'before');
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-drag.png' });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length)).toBe(0);
  await tab(page, 'A1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-rename.png' });
});

test('pressing the close control cannot start a parent-tab reorder', async ({ page }) => {
  await open(page);
  await tab(page, 'A1').hover();
  const close = tab(page, 'A1').getByRole('button', { name: '关闭', exact: true });
  await close.dragTo(tab(page, 'browser'), { targetPosition: { x: 90, y: 12 } });
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
});

test('the full close target accepts clicks outside its glyph without selecting or dragging a tab', async ({ page }) => {
  await open(page);
  for (const [theme, width, grouped] of [['dark', 1280, false], ['light', 490, true]]) {
    await page.setViewportSize({ width, height: 300 });
    await page.evaluate(({ theme, grouped }) => {
      document.documentElement.dataset.theme = theme;
      window.tabFixture.palette(theme === 'light' ? '#db923d' : null);
      if (grouped) window.tabFixture.add('A');
    }, { theme, grouped });
    // A freshly added tab enters with a short translate; measure the hit point
    // only after it settles so the close target cannot move before the click.
    await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === "running").length)).toBe(0);
    const target = tab(page, grouped ? 'A2' : 'B1');
    await target.hover();
    const hit = await target.locator('.tab__close').evaluate(el => {
      const badge = el.getBoundingClientRect();
      const glyph = el.querySelector('svg').getBoundingClientRect();
      const x = badge.right - 2;
      const y = badge.bottom - 2;
      return { x, y, hitWidth: badge.width, hitHeight: badge.height,
        glyphWidth: glyph.width, glyphHeight: glyph.height,
        outsideGlyph: x > glyph.right && y > glyph.bottom,
        ownsPoint: document.elementFromPoint(x, y)?.closest('.tab__close') === el };
    });
    expect(hit).toMatchObject({ hitWidth: 28, hitHeight: 28, outsideGlyph: true, ownsPoint: true });
    expect(hit.glyphWidth).toBeCloseTo(16, 3);
    expect(hit.glyphHeight).toBeCloseTo(16, 3);
    await page.mouse.move(hit.x, hit.y);
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-close-target-${theme}.png` });
    await page.mouse.down();
    await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
    await page.mouse.up();
    await expect(target).toHaveCount(0);
    await expect(tab(page, 'A1')).toHaveAttribute('aria-selected', 'true');
  }
});

test('a single rounded surface wraps each contiguous connection segment and follows split, merge, close and scroll', async ({ page }) => {
  await open(page);
  const groups = page.locator('[data-connection-group]');
  const a = page.locator('[data-connection-group="ssh:A"]');
  await expect(groups).toHaveCount(0);
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect(a).toHaveAttribute('data-first-tab', 'A1');
  await expect(a).toHaveAttribute('data-last-tab', 'A2');
  async function enclosed(firstId, lastId, group) {
    await expect.poll(async () => {
      const [first, last, background] = await Promise.all([tab(page, firstId).boundingBox(), tab(page, lastId).boundingBox(), group.boundingBox()]);
      return Math.max(Math.abs(background.x - first.x + 2), Math.abs(background.x + background.width - last.x - last.width - 2));
    }).toBeLessThan(1);
  }
  await enclosed('A1', 'A2', a);
  await tab(page, 'A2').click(); await expect(tab(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'A1')).toHaveAttribute('aria-selected', 'false');
  await move(page, 'B1', 'A2', 'before');
  await expect(a).toHaveCount(2); await expect(groups).toHaveCount(3);
  await enclosed('A1', 'A1', a.first()); await enclosed('A2', 'A2', a.last());
  await move(page, 'B1', 'A2', 'after');
  await expect(a).toHaveCount(1); await expect(groups).toHaveCount(2);
  await enclosed('A1', 'A2', a);
  await page.evaluate(() => window.tabFixture.close(['A2']));
  await expect(groups).toHaveCount(0);
  await expect(page.locator('.tab--connection-start')).toHaveCount(0);
  await page.evaluate(() => window.tabFixture.add('B'));
  await enclosed('A1', 'A1', a);
  await page.setViewportSize({ width: 360, height: 300 });
  await page.locator('.tab-strip').evaluate(el => { el.scrollLeft = 60; });
  await enclosed('A1', 'A1', a);
  await page.evaluate(() => window.tabFixture.close(['A1']));
  await expect(a).toHaveCount(0); await expect(groups).toHaveCount(1);
  await expect(page.getByRole('tab')).toHaveCount(4);
});

test('sorting survives blocked native HTML drag events and keeps native titlebar mouse handling separate', async ({ page }) => {
  await page.addInitScript(() => {
    window.nativeDrags = 0;
    window.nativeWindowMoves = 0;
    document.addEventListener('dragstart', event => { window.nativeDrags++; event.preventDefault(); event.stopImmediatePropagation(); }, true);
    document.addEventListener('mousedown', event => {
      if (event.target.closest('[data-tauri-drag-region]')) window.nativeWindowMoves++;
    });
  });
  await open(page);
  await move(page, 'A1', 'browser', 'after');
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser', 'A1']);
  expect(await page.evaluate(() => window.nativeDrags)).toBe(0);
  expect(await page.evaluate(() => window.nativeWindowMoves)).toBe(0);
  await page.locator('.titlebar__drag').click();
  expect(await page.evaluate(() => window.nativeWindowMoves)).toBe(1);
});

test('small movement stays a click; pointer cancellation and capture loss never commit', async ({ page }) => {
  await open(page);
  await start(page, 'B1');
  const box = await tab(page, 'B1').boundingBox();
  await page.mouse.move(box.x + 42, box.y + box.height / 2); await page.mouse.up();
  await expect(tab(page, 'B1')).toHaveAttribute('aria-selected', 'true');
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    await start(page, 'A1'); await hover(page, 'browser', 'after');
    await tab(page, 'A1').evaluate((el, type) => {
      el.dispatchEvent(new PointerEvent(type, { pointerId: window.tabPointerId, bubbles: true }));
    }, type);
    await expect(page.locator('.is-dragging, .is-drop-target')).toHaveCount(0);
    await page.mouse.up();
    expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  }
});

test('the dragged tab follows the pointer while other tabs preview their new positions', async ({ page }) => {
  await open(page);
  const initial = await tab(page, 'A1').boundingBox();
  const slot = await tab(page, 'A1').evaluate(el => el.offsetLeft);
  const target = await tab(page, 'B1').boundingBox();
  const pointerX = target.x + 90, pointerY = target.y + target.height / 2;
  await start(page, 'A1');
  await page.mouse.move(pointerX, pointerY, { steps: 8 });
  await expect(tab(page, 'A1')).toHaveClass(/is-dragging/);
  const floating = await tab(page, 'A1').boundingBox();
  expect(floating.x).toBeCloseTo(pointerX - 40, 1);
  expect(floating.x).toBeGreaterThan(initial.x + 70);
  expect(await tab(page, 'A1').evaluate(el => el.offsetLeft)).toBe(slot);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-tab-id]')?.dataset.tabId, { x: pointerX, y: pointerY })).toBe('A1');
  await expect(page.locator('.tab-strip__drag-space')).toBeVisible();
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await expect(page.locator('.tab-strip__drop-marker')).toHaveCount(0);
  await expect(tab(page, 'A1')).toHaveCSS('border-left-width', '2px');
  expect((await tab(page, 'A1').boundingBox()).width).toBeCloseTo(150, 1);
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-floating-dark.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; window.tabFixture.palette('#db923d'); });
  await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-floating-light.png' });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(tab(page, 'A1')).not.toHaveClass(/is-dragging/);
  expect(await tab(page, 'A1').evaluate(el => el.style.translate)).toBe('');
  await expect.poll(async () => Math.abs((await tab(page, 'A1').boundingBox()).x - initial.x)).toBeLessThan(1);
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  await start(page, 'A1'); await hover(page, 'B1', 'after');
  const destination = await page.locator('.tab-strip__drag-space').evaluate(el => ({ id: el.dataset.dropId, side: el.dataset.dropSide }));
  const expected = ['B1', 'editor', 'browser'];
  expected.splice(expected.indexOf(destination.id) + (destination.side === 'after' ? 1 : 0), 0, 'A1');
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(expected);
  expect(await tab(page, 'A1').evaluate(el => el.style.translate)).toBe('');
});

test('floating position compensates edge scrolling and does not enlarge the scroll range', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 300 }); await open(page);
  await page.evaluate(() => { for (let i = 0; i < 8; i++) window.tabFixture.add('B'); });
  await expect(tabs(page)).toHaveCount(12);
  const width = await page.locator('.tab-strip').evaluate(el => el.scrollWidth);
  const viewport = await page.locator('.tab-strip').boundingBox();
  await start(page, 'A1');
  await page.mouse.move(viewport.x + viewport.width - 2, viewport.y + viewport.height / 2, { steps: 6 });
  await expect.poll(() => page.locator('.tab-strip').evaluate(el => el.scrollLeft)).toBeGreaterThan(100);
  const left = (await tab(page, 'A1').boundingBox()).x;
  const draggedWidth = (await tab(page, 'A1').boundingBox()).width;
  expect(left).toBeCloseTo(viewport.x + viewport.width - draggedWidth - 2, 1);
  expect(await page.locator('.tab-strip').evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(width);
  await page.waitForTimeout(100);
  expect((await tab(page, 'A1').boundingBox()).x).toBeCloseTo(left, 1);
  await page.mouse.move(250, 160); await page.mouse.up();
  await expect(page.locator('.is-dragging, .is-drop-target, .tab-strip__drop-marker')).toHaveCount(0);
  expect(await tab(page, 'A1').evaluate(el => el.style.translate)).toBe('');
});

test('source keeps its initial slot and a strict majority overlap opens an animated destination without jitter', async ({ page }) => {
  await open(page);
  const source = await tab(page, 'browser').boundingBox();
  const targetBox = await tab(page, 'editor').boundingBox();
  await start(page, 'browser');
  await page.mouse.move(source.x + 48, source.y + source.height / 2);
  await expect(tab(page, 'browser')).toHaveCSS('position', 'absolute');
  await expect(page.locator('.tab-strip__drag-space')).toHaveAttribute('data-drop-id', 'browser');
  expect(await tab(page, 'browser').evaluate(el => el.style.position)).toBe('absolute');
  const half = targetBox.x + targetBox.width / 2 + 40;
  await page.mouse.move(half, targetBox.y + targetBox.height / 2);
  await expect(page.locator('.tab-strip__drag-space')).toHaveAttribute('data-drop-id', 'browser');
  await page.mouse.move(half - 2, targetBox.y + targetBox.height / 2);
  const space = page.locator('.tab-strip__drag-space');
  await expect(space).toHaveAttribute('data-drop-id', 'editor');
  await expect(space).toHaveAttribute('data-drop-side', 'before');
  expect(await tab(page, 'editor').evaluate(el => el.getAnimations().some(a => a.effect?.getTiming().duration === 150))).toBe(true);
  await page.waitForTimeout(170);
  expect((await tab(page, 'editor').boundingBox()).x).toBeGreaterThan(targetBox.x + 100);
  expect(await order(page)).toEqual(['A1', 'B1', 'editor', 'browser']);
  for (let i = 0; i < 4; i++) await page.mouse.move(half - 2, targetBox.y + targetBox.height / 2);
  await expect(space).toHaveAttribute('data-drop-id', 'editor');
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-live-reflow.png' });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'browser', 'editor']);
  await expect(space).toHaveCount(0);
});

test('rightward majority overlap also reflows live and cancellation restores every tab', async ({ page }) => {
  await open(page);
  const original = await tabs(page).evaluateAll(items => items.map(el => ({ id: el.dataset.tabId, left: el.offsetLeft })));
  const source = await tab(page, 'A1').boundingBox();
  await start(page, 'A1');
  await page.mouse.move(source.x + 48, source.y + source.height / 2);
  await expect(page.locator('.tab-strip__drag-space')).toHaveAttribute('data-drop-id', 'A1');
  expect(await tab(page, 'B1').evaluate(el => el.offsetLeft)).toBe(original.find(t => t.id === 'B1').left);
  await page.waitForTimeout(170);
  const targetBox = await tab(page, 'editor').boundingBox();
  const half = targetBox.x - targetBox.width / 2 + 40;
  await page.mouse.move(half, targetBox.y + targetBox.height / 2);
  await expect(page.locator('.tab-strip__drag-space')).toHaveAttribute('data-drop-id', 'A1');
  await page.mouse.move(half + 2, targetBox.y + targetBox.height / 2);
  await expect(page.locator('.tab-strip__drag-space')).toBeVisible();
  await expect.poll(() => tab(page, 'editor').evaluate(el => el.offsetLeft)).toBeLessThan(targetBox.x - 100);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect.poll(() => tabs(page).evaluateAll(items => items.map(el => ({ id: el.dataset.tabId, left: el.offsetLeft })))).toEqual(original);
  await expect(page.locator('.tab-strip__drag-space')).toHaveCount(0);
  expect(await order(page)).toEqual(original.map(t => t.id));
});


test('starting a drag preserves every neighboring tab and connection gap', async ({ page }) => {
  await open(page);
  for (const id of ['A1', 'B1', 'editor', 'browser']) {
    const original = await tabs(page).evaluateAll(items => items.map(el => [el.dataset.tabId, el.offsetLeft]));
    const source = await tab(page, id).boundingBox();
    await start(page, id);
    await page.mouse.move(source.x + 48, source.y + source.height / 2);
    await expect(page.locator('.tab-strip__drag-space')).toHaveAttribute('data-drop-id', id);
    expect(await tabs(page).evaluateAll(items => items.map(el => [el.dataset.tabId, el.offsetLeft]))).toEqual(original);
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-keep-slot-${id}.png` });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await expect(page.locator('.tab-strip__drag-space')).toHaveCount(0);
  }
});

test('connection backgrounds keep their complete bounds when a middle tab displaces either group edge', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.tabFixture.add('A'); window.tabFixture.add('A'); });
  const backgrounds = page.locator('[data-connection-group]');
  const bounds = () => backgrounds.evaluateAll(items => items.map(el => ({ first: el.dataset.firstTab, last: el.dataset.lastTab, left: el.offsetLeft, width: el.offsetWidth, top: el.offsetTop, height: el.offsetHeight })));
  await expect(page.locator('[data-connection-group="ssh:A"]')).toHaveAttribute('data-last-tab', 'A3');
  await expect.poll(() => backgrounds.evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length)).toBe(0);
  const original = await bounds();
  for (const [theme, target, side] of [['dark', 'A1', 'before'], ['light', 'A3', 'after']]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; window.tabFixture.palette(theme === 'light' ? '#db923d' : null); }, theme);
    const edgeLeft = await tab(page, target).evaluate(el => el.offsetLeft);
    await start(page, 'A2'); await hover(page, target, side);
    await expect(page.locator('.tab-strip')).toHaveClass(/is-reordering/);
    await page.waitForTimeout(180);
    expect(Math.abs(await tab(page, target).evaluate(el => el.offsetLeft) - edgeLeft)).toBeGreaterThan(100);
    expect(await bounds()).toEqual(original);
    expect(await backgrounds.evaluateAll(items => items.every(el => getComputedStyle(el).transitionDuration === '0s'))).toBe(true);
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-fixed-background-${theme}.png` });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await expect.poll(bounds).toEqual(original);
  }
  await move(page, 'A2', 'editor', 'after');
  await expect(page.locator('[data-connection-group="ssh:A"]')).toHaveCount(2);
  await expect.poll(() => backgrounds.evaluateAll(items => items.every(el => !el.closest('.is-reordering')))).toBe(true);
});

test('one-click regroup restores connection adjacency while preserving the active workspace and content', async ({ page }) => {
  await open(page);
  const regroup = page.getByRole('button', { name: '按连接重排标签', exact: true });
  await expect(regroup).toHaveCount(0);
  await page.evaluate(() => window.tabFixture.add('A'));
  await expect(regroup).toHaveCount(0);
  await start(page, 'A2'); await hover(page, 'browser', 'after');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(regroup).toHaveCount(0);
  await move(page, 'A2', 'A1', 'before');
  await expect(regroup).toHaveCount(0);
  await move(page, 'A2', 'browser', 'after');
  await expect.poll(() => order(page)).toEqual(['A1', 'B1', 'editor', 'browser', 'A2']);
  await expect(regroup).toBeEnabled();
  const expectRightAligned = async () => {
    const gap = await regroup.evaluate(el => el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right);
    expect(gap).toBeCloseTo(4, 1);
  };
  await expectRightAligned();
  await tab(page, 'browser').click();
  await page.getByRole('textbox', { name: '保留的工作区内容' }).fill('keep this draft');
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-regroup-dark.png' });
  await page.setViewportSize({ width: 490, height: 300 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; window.tabFixture.palette('#db923d'); });
  await page.waitForTimeout(200);
  await expect(regroup).toBeVisible();
  await expectRightAligned();
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-regroup-light-narrow.png' });
  await regroup.focus(); await regroup.press('Enter');
  await expect.poll(() => order(page)).toEqual(['A1', 'A2', 'B1', 'editor', 'browser']);
  await expect(regroup).toHaveCount(0);
  await expect(tab(page, 'browser')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'browser')).toBeFocused();
  await expect(page.getByRole('textbox', { name: '保留的工作区内容' })).toHaveValue('keep this draft');
  await expect(page.locator('[data-connection-group="ssh:A"]')).toHaveCount(1);
});

test('regroup cannot conflict with a drag or an inline rename', async ({ page }) => {
  await open(page); await page.evaluate(() => window.tabFixture.add('A'));
  await move(page, 'A2', 'browser', 'after');
  const regroup = page.getByRole('button', { name: '按连接重排标签', exact: true });
  await expect(regroup).toBeEnabled();
  const source = await tab(page, 'A1').boundingBox();
  await start(page, 'A1'); await page.mouse.move(source.x + 48, source.y + source.height / 2);
  await expect(regroup).toBeDisabled();
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect.poll(() => tabs(page).evaluateAll(items => items.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length)).toBe(0);
  await tab(page, 'A1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
  await expect(regroup).toBeDisabled();
  await page.getByRole('textbox', { name: '标签名称' }).press('Escape');
  await expect(regroup).toBeEnabled();
});

test('regroup hides again after manually restoring connection adjacency', async ({ page }) => {
  await open(page); await page.evaluate(() => window.tabFixture.add('A'));
  const regroup = page.getByRole('button', { name: '按连接重排标签', exact: true });
  await move(page, 'A2', 'browser', 'after');
  await expect(regroup).toBeVisible();
  await move(page, 'A2', 'A1', 'before');
  await expect.poll(() => order(page)).toEqual(['A2', 'A1', 'B1', 'editor', 'browser']);
  await expect(regroup).toHaveCount(0);
});

test('connection close includes renamed and separated siblings, preserving other connections and surfaces', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.tabFixture.add('A'); window.tabFixture.add('A'); });
  await move(page, 'A2', 'browser', 'after');
  await tab(page, 'A2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改标签名称', exact: true }).click();
  await page.getByRole('textbox', { name: '标签名称' }).fill('maintenance');
  await page.getByRole('textbox', { name: '标签名称' }).press('Enter');
  await tab(page, 'B1').click();
  await tab(page, 'A1').focus(); await page.keyboard.press('Shift+F10');
  const action = page.getByRole('menuitem', { name: '关闭当前连接的所有窗口', exact: true });
  await expect(action).toBeVisible();
  await expect(action).toHaveAttribute('title', '关闭当前工作台中此连接的全部终端窗口');
  await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-close-connection-dark.png' });
  await page.setViewportSize({ width: 490, height: 300 });
  await page.keyboard.press('Escape');
  // Finish the resize (which intentionally dismisses menus) before reopening.
  await page.waitForTimeout(200);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; window.tabFixture.palette('#db923d'); });
  await tab(page, 'A1').focus(); await page.keyboard.press('Shift+F10');
  await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/duo-workspace-tabs-close-connection-light-narrow.png' });
  await action.focus(); await action.press('Enter');
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser']);
  await expect(tab(page, 'B1')).toHaveAttribute('aria-selected', 'true');
});

test('connection close is absent on non-SSH tabs and available for a single SSH window', async ({ page }) => {
  await open(page);
  for (const id of ['editor', 'browser']) {
    await tab(page, id).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: '关闭当前连接的所有窗口', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await tab(page, 'B1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭当前连接的所有窗口', exact: true }).click();
  await expect.poll(() => order(page)).toEqual(['A1', 'editor', 'browser']);
});

test('connection close ends all selected SSH tabs without prompting for each task', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.tabFixture.add('A'); window.tabFixture.add('A'); window.tabFixture.running(['A1', 'A2']); });
  await expect(tabs(page)).toHaveCount(6);
  await tab(page, 'A3').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭当前连接的所有窗口', exact: true }).click();
  await expect.poll(() => order(page)).toEqual(['B1', 'editor', 'browser']);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('all tabs hide close controls by default and reveal them on hover without shifting the label', async ({ page }) => {
  await open(page);
  const expectShown = locator => expect.poll(() => locator.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
  const expectHidden = locator => expect.poll(() => locator.evaluate(el => getComputedStyle(el).opacity)).toBe('0');
  await tab(page, 'B1').click();
  await page.mouse.move(200, 200);
  await expect(tab(page, 'B1')).toHaveAttribute('aria-selected', 'true');
  await expectHidden(tab(page, 'B1').locator('.tab__close'));
  await tab(page, 'A1').click();
  await page.mouse.move(200, 200);
  const titleLayout = () => page.evaluate(() => Object.fromEntries(['A1', 'B1'].map(id => {
    const el = document.querySelector(`[data-tab-id="${id}"]`);
    const tabBounds = el.getBoundingClientRect();
    const title = el.querySelector('.tab__title').getBoundingClientRect();
    const close = el.querySelector('.tab__close').getBoundingClientRect();
    return [id, {
      titleLeft: title.left - tabBounds.left, titleWidth: title.width,
      titleGap: close.left - title.right, closeWidth: close.width,
      closeRight: tabBounds.right - close.right,
      centered: Math.abs((close.top + close.bottom - title.top - title.bottom) / 2) < 1,
    }];
  })));
  for (const [theme, width, color] of [['dark', 1280, null], ['light', 490, '#db923d']]) {
    await page.setViewportSize({ width, height: 300 });
    await page.evaluate(([theme, color]) => { document.documentElement.dataset.theme = theme; window.tabFixture.palette(color); }, [theme, color]);
    await page.mouse.move(200, 200);
    const activeClose = tab(page, 'A1').locator('.tab__close');
    const hoverClose = tab(page, 'B1').locator('.tab__close');
    await expectHidden(activeClose);
    await expectHidden(hoverClose);
    const before = await titleLayout();
    expect(before.A1).toEqual(before.B1);
    expect(before.A1).toMatchObject({ titleGap: 8, closeWidth: 28, closeRight: 5, centered: true });
    await tab(page, 'B1').hover();
    await expectShown(hoverClose);
    await expectHidden(activeClose);
    expect(await titleLayout()).toEqual(before);
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-close-hover-${theme}.png`, animations: 'disabled' });
    await tab(page, 'A1').hover();
    await activeClose.hover();
    await expectShown(activeClose);
    await expect(activeClose).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: `/tmp/duo-workspace-tabs-close-active-${theme}.png`, animations: 'disabled' });
    await page.mouse.move(200, 200);
    await expectHidden(hoverClose);
    await expectHidden(activeClose);
    await tab(page, 'A1').hover();
    await expectShown(activeClose);
    await page.mouse.move(200, 200);
    await expectHidden(activeClose);
  }
  await tab(page, 'A1').focus();
  await page.keyboard.press('Home');
  await expect(tab(page, 'A1')).toBeFocused();
  const close = tab(page, 'A1').getByRole('button', { name: '关闭', exact: true });
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await expectShown(close);
  await page.keyboard.press('Enter');
  await expect(tab(page, 'A1')).toHaveCount(0);
});

test('terminal running tasks keep their animated border regardless of system motion preference', async ({ page }) => {
  await page.setViewportSize({ width: 490, height: 300 });
  await open(page);
  await page.evaluate(() => window.tabFixture.running(['A1']));
  const terminal = tab(page, 'A1');
  const border = terminal.locator('.tab__running-border');
  await expect(border).toHaveCount(1);
  await expect(terminal).toHaveAttribute('aria-label', /命令正在运行/);
  await expect(terminal.locator('.tab__kind-icon svg')).not.toHaveClass(/is-running/);
  const before = await terminal.boundingBox();
  await page.waitForTimeout(550);
  await expect(border).toHaveCSS('pointer-events', 'none');
  await expect(border.locator('rect').first()).toHaveCSS('stroke-width', '1.5px');
  for (const width of [110, 220]) {
    const distances = await border.evaluate((el, width) => {
      el.style.width = width + 'px';
      const path = el.querySelector('rect');
      const animation = el.getAnimations().find(a => a.animationName === 'tab-running-border');
      animation.pause();
      const offsets = Array.from({ length: 16 }, (_, i) => {
        animation.currentTime = 300 + i * 250;
        return -parseFloat(getComputedStyle(path).strokeDashoffset) / path.pathLength.baseVal;
      });
      const length = path.getTotalLength();
      el.style.removeProperty('width');
      animation.play();
      return { offsets, length };
    }, width);
    expect(distances.length).toBeGreaterThan(2 * width);
    distances.offsets.forEach((offset, i) => expect(offset).toBeCloseTo(i / 16, 4));
  }
  expect(await terminal.locator('.tab__kind-icon svg').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; window.tabFixture.palette('#628eaf'); }, theme);
    await terminal.hover();
    await expect(terminal.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
    await page.screenshot({ path: '/tmp/duo-terminal-running-' + theme + '.png' });
  }
  const after = await terminal.boundingBox();
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await border.evaluate(el => getComputedStyle(el).animationName)).toContain('tab-running-border');
  await terminal.click();
  await expect(terminal).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.tabFixture.running([]));
  await expect(border).toHaveCount(0);
  await expect(terminal).not.toHaveAttribute('aria-label', /命令正在运行/);
});

test('background terminal completion shows a green dot until selected and never treats disconnect as completion', async ({ page }) => {
  await open(page);
  const a = tab(page, 'A1'), b = tab(page, 'B1');
  const dot = b.locator('.tab__completion-dot');
  await expect(dot).toHaveCount(0);
  await page.evaluate(() => window.tabFixture.running(['A1', 'B1']));
  await expect(b.locator('.tab__running-border')).toHaveCount(1);
  await page.evaluate(() => window.tabFixture.running([]));
  await expect(dot).toHaveCount(1);
  await expect(a.locator('.tab__completion-dot')).toHaveCount(0);
  await expect(b).toHaveAttribute('aria-label', /任务已完成/);
  await expect(b.locator('.tab__running-border')).toHaveCount(0);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.screenshot({ path: '/tmp/duo-terminal-completed-' + theme + '.png' });
  }
  await b.click();
  await expect(dot).toHaveCount(0);
  await a.click();
  await expect(dot).toHaveCount(0);
  await page.evaluate(() => window.tabFixture.running(['B1']));
  await expect(b.locator('.tab__running-border')).toHaveCount(1);
  await page.evaluate(() => window.tabFixture.running([]));
  await expect(dot).toHaveCount(1);
  await page.evaluate(() => window.tabFixture.running(['B1']));
  await expect(dot).toHaveCount(0);
  await page.evaluate(() => { window.tabFixture.disconnected(['B1']); window.tabFixture.running([]); });
  await expect(dot).toHaveCount(0);
});

test('SSH close acts directly for running and idle tabs by click and keyboard', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.tabFixture.running(['A1']));
  for (const [id, theme, width] of [['A1', 'dark', 1280], ['B1', 'light', 490]]) {
    await page.setViewportSize({ width, height: 420 });
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      window.tabFixture.palette(theme === 'light' ? '#db923d' : null);
    }, theme);
    await tab(page, id).click();
    const button = tab(page, id).getByRole('button', { name: '关闭', exact: true });
    await expect(button).toHaveAttribute('title', '关闭并结束此终端的前台任务');
    if (id === 'A1') await button.click();
    else await button.press('Enter');
    await expect(tab(page, id)).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  }
  await expect.poll(() => order(page)).toEqual(['editor', 'browser']);
});

test('window exit keeps a single cancellable decision', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { void window.tabFixture.closeWindow(); });
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button')).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: '保留窗口' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(tab(page, 'A1')).toHaveCount(1);
});
