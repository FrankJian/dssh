import {test,expect} from '@playwright/test';
for(const native of [false,true])test(`copy feedback follows actual clipboard success and failure without leaking contents (native=${native})`,async({page})=>{
 await page.addInitScript(native=>{
  window.copyFail=false;window.copied=[];
  const write=async text=>{if(window.copyFail)throw new Error('denied');window.copied.push(text);};
  Object.defineProperty(navigator,'clipboard',{value:{writeText:write},configurable:true});
  if(native){window.isTauri=true;window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='plugin:clipboard-manager|write_text')await write(args.text);}};}
 },native);
 await page.goto('/tests/api/feedback-audit.html');const copy=page.getByRole('button',{name:'复制内容',exact:true});await copy.click();
 await expect(copy).toHaveAttribute('data-press-feedback','true');await expect(page.locator('.toast-host')).toContainText('已复制到剪贴板');await expect(page.locator('.toast-host')).not.toContainText('test content');
 await copy.press('Enter');await expect(page.locator('.toast')).toHaveCount(1);expect(await page.evaluate(()=>window.copied)).toEqual(['test content','test content']);
 await page.getByRole('button',{name:'关闭',exact:true}).click();await page.evaluate(()=>window.copyFail=true);await copy.click();await expect(page.locator('.toast[data-kind=error]')).toContainText('复制失败');await expect(page.locator('.toast[data-kind=success]')).toHaveCount(0);
});
test('refresh busy state prevents duplicate activation, preserves dimensions and handles failure',async({page})=>{
 await page.goto('/tests/api/feedback-audit.html');const refresh=page.getByRole('button',{name:'刷新内容',exact:true});const before=await refresh.boundingBox();
 await refresh.click();await expect(refresh).toBeDisabled();await expect(refresh).toHaveAttribute('aria-busy','true');await refresh.evaluate(node=>node.click());await expect(page.getByLabel('执行次数')).toHaveText('1');
 expect(await refresh.boundingBox()).toEqual(before);await expect(page.locator('.toast[data-kind=success]')).toHaveCount(0);
 await page.evaluate(()=>window.failRefresh());await expect(refresh).toBeEnabled();await expect(page.locator('.toast[data-kind=error]')).toContainText('刷新失败');
 await refresh.focus();await refresh.press('Space');await expect(refresh).toBeDisabled();await page.evaluate(()=>window.finishRefresh());await expect(refresh).toBeEnabled();await expect(page.locator('.toast[data-kind=success]')).toContainText('已刷新');
 await page.getByRole('button',{name:'普通操作',exact:true}).press('Enter');await expect(page.getByLabel('执行次数')).toHaveText('3');await expect(page.getByRole('button',{name:'普通操作',exact:true})).toHaveAttribute('data-press-feedback','true');
 await expect(page.getByRole('button',{name:'普通操作',exact:true})).not.toHaveAttribute('data-press-feedback');
 await expect(page.getByRole('button',{name:'不可用',exact:true})).not.toHaveAttribute('data-press-feedback');
});
test('busy feedback keeps its animation and fits narrow custom palettes',async({page})=>{
 await page.goto('/tests/api/feedback-audit.html');await page.setViewportSize({width:380,height:700});await page.emulateMedia({reducedMotion:'reduce'});await page.getByRole('button',{name:'自定义配色',exact:true}).click();
 const refresh=page.getByRole('button',{name:'刷新内容',exact:true});await refresh.click();
 expect(await refresh.locator('svg').evaluate(node=>getComputedStyle(node).animationName)).toBe('action-working');await expect(refresh).toHaveAttribute('aria-busy','true');
 await page.evaluate(()=>window.finishRefresh());await expect(page.locator('.toast-host')).toContainText('已刷新');
 for(const theme of ['light','dark']){await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await page.screenshot({path:`/tmp/dssh-button-feedback-${theme}.png`,animations:'disabled'});const rect=await page.locator('.toast').boundingBox();expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(380);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
});
