import {test,expect} from '@playwright/test';

test('returning to a filtered combo box cannot commit a stale candidate', async ({ page }) => {
  await page.goto('/tests/api/ui-audit.html');
  const box = page.getByRole('combobox', { name: '模型选择外部' });
  await box.fill('29');
  await box.press('ArrowDown');
  await expect(box).toHaveAttribute('aria-activedescendant', /-list-0$/);
  await box.press('Tab');
  await box.focus();
  await expect(box).not.toHaveAttribute('aria-activedescendant', /.+/);
  await box.press('Enter');
  await expect(box).toHaveValue('29');
  await box.press('ArrowDown');
  await box.press('Enter');
  await expect(box).toHaveValue('0');
});

for (const legacy of [false, true]) test(`Tab exits menus without committing inside dialogs (legacy=${legacy})`, async ({ page }) => {
  if (legacy) await page.addInitScript(() => Object.defineProperty(HTMLElement.prototype, 'showPopover', { value: undefined, configurable: true }));
  await page.goto('/tests/api/ui-audit.html');
  await page.getByRole('button', { name: '打开测试弹窗' }).click();
  const dialog = page.getByRole('dialog');
  const plain = dialog.getByRole('button', { name: '裁切选择弹窗' });
  const search = dialog.getByRole('button', { name: '搜索选择弹窗' });
  await plain.click();
  await page.keyboard.press('End');
  await expect(dialog.getByRole('option').last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await search.click();
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(plain).toBeFocused();
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await expect(plain).toContainText('选项 0');
});
async function inViewport(locator,page){const rect=await locator.boundingBox();const size=page.viewportSize();expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.y).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(size.width+1);expect(rect.y+rect.height).toBeLessThanOrEqual(size.height+1);}
for(const legacy of [false,true])test(`shared overlays escape clipping and remain interactive in dialogs (legacy=${legacy})`,async({page})=>{
 if(legacy)await page.addInitScript(()=>Object.defineProperty(HTMLElement.prototype,'showPopover',{value:undefined,configurable:true}));
 await page.goto('/tests/api/ui-audit.html');await page.getByRole('button',{name:'裁切选择外部',exact:true}).click();let menu=page.getByRole('listbox',{name:'裁切选择外部',exact:true});await inViewport(menu.locator('..'),page);await menu.getByRole('option',{name:'选项 10',exact:true}).click();await expect(page.getByRole('button',{name:'裁切选择外部',exact:true})).toContainText('选项 10');
 await page.getByRole('button',{name:'裁切选择外部',exact:true}).click();
 await page.evaluate(()=>document.dispatchEvent(new Event('scroll')));
 await expect(menu).toBeVisible();
 await menu.getByRole('option',{name:'选项 11',exact:true}).click();
 if(legacy){
  const trigger=page.getByRole('button',{name:'裁切选择外部',exact:true});
  await trigger.evaluate(node=>{const owner=node.closest('.select-menu').parentElement;owner.setAttribute('role','dialog');owner.style.transform='translateX(3px)';});
  await trigger.click();await inViewport(menu.locator('..'),page);
  expect(await menu.evaluate(node=>!!node.closest('[role="dialog"]'))).toBe(true);
  await menu.getByRole('option',{name:'选项 12',exact:true}).click();
  expect(await trigger.evaluate(node=>node.closest('.select-menu').parentElement.style.overflow)).toBe('hidden');
 }
 await page.getByRole('button',{name:'打开测试弹窗',exact:true}).click();const dialog=page.getByRole('dialog',{name:'全局浮层检查',exact:true});await dialog.getByRole('button',{name:'裁切选择弹窗',exact:true}).click();menu=dialog.getByRole('listbox',{name:'裁切选择弹窗',exact:true});await inViewport(menu.locator('..'),page);await expect(menu.getByRole('option',{name:'选项 1',exact:true})).toBeDisabled();await menu.getByRole('option',{name:'选项 15',exact:true}).click();await expect(dialog.getByRole('button',{name:'裁切选择弹窗',exact:true})).toBeFocused();
 await dialog.getByRole('button',{name:'搜索选择弹窗',exact:true}).click();await dialog.getByRole('searchbox',{name:'搜索选择弹窗搜索',exact:true}).fill('选项 25');await expect(dialog.getByRole('option')).toHaveCount(1);await page.keyboard.press('Enter');await expect(dialog.getByRole('button',{name:'搜索选择弹窗',exact:true})).toContainText('选项 25');
 await dialog.getByRole('combobox',{name:'模型选择弹窗',exact:true}).fill('29');await dialog.getByRole('listbox',{name:'模型选择弹窗',exact:true}).getByRole('option').click();await expect(dialog.getByRole('combobox',{name:'模型选择弹窗',exact:true})).toHaveValue('29');
 await dialog.getByRole('button',{name:'裁切选择弹窗',exact:true}).click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await expect(dialog.getByRole('button',{name:'裁切选择弹窗',exact:true})).toBeFocused();await expect(dialog.getByRole('listbox')).toHaveCount(0);
 await dialog.getByRole('button',{name:'打开嵌套确认',exact:true}).click();const nested=page.getByRole('dialog',{name:'嵌套确认',exact:true});await nested.getByRole('button',{name:'裁切选择嵌套',exact:true}).click();await nested.getByRole('option',{name:'选项 4',exact:true}).click();await page.keyboard.press('Escape');await expect(nested).toHaveCount(0);await expect(dialog).toBeVisible();
});

test('shared overlays flip at viewport edges, clamp long choices, and resize safely',async({page})=>{
 await page.setViewportSize({width:600,height:500});await page.goto('/tests/api/ui-audit.html');await page.getByRole('button',{name:'切换底部位置',exact:true}).click();await page.getByRole('combobox',{name:'模型选择外部',exact:true}).focus();await inViewport(page.getByRole('listbox',{name:'模型选择外部',exact:true}),page);await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'搜索选择外部',exact:true}).click();let popup=page.getByRole('listbox',{name:'搜索选择外部',exact:true}).locator('..');await inViewport(popup,page);expect(await popup.getAttribute('data-side')).toBe('top');await page.setViewportSize({width:380,height:360});await page.waitForTimeout(50);await inViewport(popup,page);await page.keyboard.press('Escape');await page.getByRole('button',{name:'打开测试弹窗',exact:true}).click();await page.getByRole('button',{name:'搜索选择弹窗',exact:true}).click();await page.getByRole('searchbox',{name:'搜索选择弹窗搜索',exact:true}).fill('long option');popup=page.getByRole('listbox',{name:'搜索选择弹窗',exact:true}).locator('..');await inViewport(popup,page);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

test('shared dialog and dropdown surfaces fit custom colors, narrow windows and reduced motion',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto('/tests/api/ui-audit.html');
 for(const [theme,width] of [['浅色',1000],['深色',1000],['浅色',380]]){
  await page.setViewportSize({width,height:700});
  await page.getByRole('button',{name:theme,exact:true}).click();
  await page.getByRole('button',{name:'自定义配色',exact:true}).click();
  await page.getByRole('button',{name:'打开测试弹窗',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'全局浮层检查',exact:true});
  await dialog.getByRole('button',{name:'搜索选择弹窗',exact:true}).click();
  const popup=dialog.getByRole('listbox',{name:'搜索选择弹窗',exact:true}).locator('..');
  await inViewport(dialog,page);await inViewport(popup,page);
  expect(await popup.evaluate(node=>getComputedStyle(node).animationName)).toBe('anchored-layer-appear');
  await page.screenshot({animations:'disabled',path:`/tmp/dssh-overlay-audit-${theme==='浅色'?'light':'dark'}-${width}.png`});
  await page.keyboard.press('Escape');await dialog.getByRole('button',{name:'完成',exact:true}).click();
 }
});

for(const legacy of [false,true])test(`Escape owns an open selector even when macOS leaves focus on its dialog (legacy=${legacy})`,async({page})=>{
 if(legacy)await page.addInitScript(()=>Object.defineProperty(HTMLElement.prototype,'showPopover',{value:undefined,configurable:true}));
 await page.goto('/tests/api/ui-audit.html');await page.getByRole('button',{name:'打开测试弹窗',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'全局浮层检查',exact:true});const trigger=dialog.getByRole('button',{name:'裁切选择弹窗',exact:true});
 await dialog.evaluate(node=>{node.tabIndex=-1;node.focus();});await trigger.evaluate(node=>node.addEventListener('mousedown',event=>event.preventDefault(),{once:true}));await trigger.click();
 await expect(dialog.getByRole('listbox')).toBeVisible();await expect(dialog).toBeFocused();await page.keyboard.press('Escape');
 await expect(dialog).toBeVisible();await expect(dialog.getByRole('listbox')).toHaveCount(0);await expect(trigger).toBeFocused();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'打开测试弹窗',exact:true})).toBeFocused();
});
