import {test,expect} from '@playwright/test';
import {expectOpaqueGridSurfaces} from './gridAppearance.mjs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
async function open(page,extra=''){
 await page.goto(`/tests/database/index.html?savedPassword=1&editableResult=1&${extra}`);
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT * FROM public.orders;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect(page.getByRole('tab',{name:'public.orders',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(page.getByRole('button',{name:'添加行',exact:true})).toBeEnabled();
}
const calls=(page,name)=>page.evaluate(name=>window.databaseFixture.calls.filter(call=>call.command===name),name);
test('switching output tabs preserves an inline draft rejected by the edit byte budget',async({page})=>{
 await open(page);
 await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();
 const input=page.getByRole('textbox',{name:'编辑 name',exact:true});
 const draft='x'.repeat(1024*1024);
 await input.fill(draft);
 const tabs=page.getByRole('tablist',{name:'数据库输出标签'});
 await tabs.getByRole('tab',{name:/^输出/}).click();
 await tabs.getByRole('tab',{name:'public.orders',exact:true}).click();
 await expect(input).toBeVisible();
 expect((await input.inputValue()).length).toBe(draft.length);
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
});
for(const theme of ['light','dark'])test(`${theme}: pending row, cell editor and context actions retain drafts without writes`,async({page})=>{
 await page.setViewportSize({width:1240,height:850});await open(page,`theme=${theme}`);
 await expect(page.getByRole('button',{name:'当前数据库空间',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'添加行',exact:true}).click();
 const fresh=page.locator('.database-grid-pending-insert');await expect(fresh).toBeVisible();
 await expect(fresh).toContainText('<null>');
 await expectOpaqueGridSurfaces(fresh.getByRole('gridcell'));
 await fresh.getByRole('gridcell').nth(1).dblclick();
 const input=page.getByRole('textbox',{name:'编辑 name',exact:true});await expect(input).toBeFocused();
 await expect(page.getByRole('dialog')).toHaveCount(0);
 await input.fill("中文 '; drop table orders; --");await input.press('Enter');
 await expect(fresh).toContainText("中文 '; drop table orders; --");
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
 await page.getByRole('tab',{name:'输出',exact:true}).click();
 await page.getByRole('tab',{name:'public.orders',exact:true}).click();await expect(fresh).toBeVisible();
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();await expect(fresh).toHaveCount(0);
 const alice=page.getByRole('gridcell',{name:'alice',exact:true});await alice.click({button:'right'});
 const menu=page.getByRole('menu',{name:'结果表格操作',exact:true});await expect(menu).toBeVisible();
 await expect(menu.getByRole('menuitem',{name:'编辑值',exact:true})).toBeVisible();await menu.getByRole('menuitem',{name:'删除行',exact:true}).click();
 await expect(page.locator('.database-grid-pending-delete')).toContainText('alice');
 await expectOpaqueGridSurfaces(page.locator('.database-grid-pending-delete').getByRole('gridcell'));
 await page.screenshot({path:join(tmpdir(),`dssh-grid-edit-${theme}.png`),animations:'disabled'});
 await page.getByRole('button',{name:'还原所有更改',exact:true}).click();await expect(fresh).toHaveCount(0);await expect(page.locator('.database-grid-pending-delete')).toHaveCount(0);
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
});
test('submit keeps exact bound changes and refreshes only after success',async({page})=>{
 await open(page);await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();
 const editor=page.getByRole('textbox',{name:'编辑 name',exact:true});await editor.fill('changed');await editor.press('Enter');
 await expectOpaqueGridSurfaces(page.locator('.database-grid-pending-update').getByRole('gridcell'));
 await page.getByRole('button',{name:'提交更改',exact:true}).click();const preview=page.getByRole('dialog',{name:'预览待提交更改'});
 await expect(preview.getByRole('textbox',{name:'待提交 SQL'})).toHaveValue(/UPDATE/);await preview.getByRole('button',{name:'提交 1 行更改',exact:true}).click();
 await expect.poll(async()=>await calls(page,'database_execute_grid_edit')).toHaveLength(1);
 const request=(await calls(page,'database_execute_grid_edit'))[0].args.request;
 expect(request.changes).toEqual([{kind:'update',values:[{column:'name',value:'changed'}],original:[{column:'id',value:'1'},{column:'name',value:'alice'}]}]);expect(request).not.toHaveProperty('approvalId');
 await expect.poll(async()=>await calls(page,'database_execute_query')).toHaveLength(2);
});
for(const failure of ['gridConflict','gridUnknown'])test(`${failure}: failed changes remain visible and unknown results cannot be replayed`,async({page})=>{
 await open(page,`${failure}=1`);await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();
 const editor=page.getByRole('textbox',{name:'编辑 name',exact:true});await editor.fill('pending');await editor.press('Enter');
 await page.getByRole('button',{name:'提交更改',exact:true}).click();await page.getByRole('button',{name:'提交 1 行更改',exact:true}).click();
 const preview=page.getByRole('dialog',{name:'预览待提交更改'});await expect(preview.getByRole('alert')).toContainText(failure==='gridUnknown'?'结果未知':'原始行已变化');
 if(failure==='gridUnknown')await expect(preview.getByRole('button',{name:'提交 1 行更改',exact:true})).toBeDisabled();
 await preview.getByRole('button',{name:'取消',exact:true}).click();await expect(page.locator('.database-grid-pending-update')).toContainText('pending');
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(1);expect(await calls(page,'database_execute_query')).toHaveLength(1);
});
for(const theme of ['light','dark'])test(`${theme}: narrow custom palette preserves borders, pending controls and keyboard editing`,async({page})=>{
 await page.setViewportSize({width:720,height:760});await open(page,`theme=${theme}`);
 await page.evaluate(async()=>{const {appPaletteTokens}=await import('/src/theme/appPalette.ts');for(const [name,value]of Object.entries(appPaletteTokens('#936ac4',document.documentElement.dataset.theme)))document.documentElement.style.setProperty(name,value);});
 const cell=page.getByRole('gridcell',{name:'alice',exact:true});await cell.click();await page.keyboard.press('F2');
 const editor=page.getByRole('textbox',{name:'编辑 name',exact:true});await expect(editor).toBeFocused();await expect(page.getByRole('dialog')).toHaveCount(0);
 expect(await editor.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
 await page.keyboard.press('Escape');await expect(page.getByRole('grid',{name:'查询结果'})).toBeFocused();
 await page.keyboard.press('Shift+F10');const menu=page.getByRole('menu',{name:'结果表格操作'});await expect(menu).toBeVisible();await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'添加行',exact:true}).click();await expect(page.getByRole('button',{name:'刷新结果',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'刷新结果',exact:true})).toBeDisabled();
 const header=page.getByRole('columnheader').first();
 const style=await header.evaluate(el=>({background:getComputedStyle(el).backgroundColor,border:getComputedStyle(el).borderRightWidth}));expect(style.border).toBe('1px');expect(style.background).not.toBe('rgba(0, 0, 0, 0)');
 expect(await cell.evaluate(el=>getComputedStyle(el).borderBottomWidth)).toBe('1px');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await expectOpaqueGridSurfaces(header);
 await expectOpaqueGridSurfaces(page.locator('.database-grid-pending-insert').getByRole('gridcell'));
 await page.screenshot({path:join(tmpdir(),`dssh-grid-narrow-custom-${theme}.png`),animations:'disabled'});
});
test('known committed edits cannot be replayed when the follow-up session status fails',async({page})=>{
 await open(page,'gridStatusFail=1');await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();
 const editor=page.getByRole('textbox',{name:'编辑 name',exact:true});await editor.fill('committed');await editor.press('Enter');
 await page.getByRole('button',{name:'提交更改',exact:true}).click();await page.getByRole('button',{name:'提交 1 行更改',exact:true}).click();
 await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.database-results>.database-error')).toContainText('写入已完成');
 await expect(page.getByRole('button',{name:'提交更改',exact:true})).toBeDisabled();await expect(page.locator('.database-grid-pending-update')).toHaveCount(0);
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(1);expect(await calls(page,'database_execute_query')).toHaveLength(1);
});

test('inline Enter, Escape, Tab and blur preserve local edit boundaries without executing SQL',async({page})=>{
 await open(page);const grid=page.getByRole('grid',{name:'查询结果'});
 await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();let editor=page.getByRole('textbox',{name:'编辑 name',exact:true});
 await editor.fill('discard');await editor.press('Escape');await expect(page.getByRole('gridcell',{name:'alice',exact:true})).toBeVisible();await expect(page.locator('.database-grid-pending-update')).toHaveCount(0);await expect(grid).toBeFocused();
 await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();await editor.fill('staged');await editor.press('Tab');await expect(page.getByRole('gridcell',{name:'2',exact:true})).toHaveAttribute('aria-selected','true');
 await page.getByRole('gridcell',{name:'staged',exact:true}).dblclick();await editor.fill('temporary');await editor.press('Escape');await expect(page.getByRole('gridcell',{name:'staged',exact:true})).toBeVisible();
 await page.getByRole('gridcell',{name:'staged',exact:true}).dblclick();await editor.fill('blurred');await page.getByRole('gridcell',{name:'bob',exact:true}).click();await expect(page.getByRole('gridcell',{name:'blurred',exact:true})).toBeVisible();
 await page.getByRole('gridcell',{name:'blurred',exact:true}).dblclick();await editor.fill('shortcut');await editor.press('ControlOrMeta+Enter');await expect(page.getByRole('gridcell',{name:'shortcut',exact:true})).toBeVisible();
 expect(await calls(page,'database_execute_query')).toHaveLength(1);expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('NULL, an empty string, literal NULL and an omitted default stay distinct inline',async({page})=>{
 await open(page);await page.getByRole('button',{name:'添加行',exact:true}).click();
 const cell=page.locator('.database-grid-pending-insert').getByRole('gridcell').nth(1);const input=page.getByRole('textbox',{name:'编辑 name',exact:true});
 const inspect=async()=>{await page.getByRole('button',{name:'预览待提交更改',exact:true}).click();const modal=page.getByRole('dialog',{name:'预览待提交更改'});await expect(modal).toBeVisible();const change=(await calls(page,'database_prepare_grid_edit')).at(-1).args.request.changes[0];await modal.getByRole('button',{name:'取消',exact:true}).click();return change;};
 await cell.dblclick();await expect(input).toHaveAttribute('placeholder','<null>');await input.press('Enter');expect((await inspect()).values).toEqual([]);
 await cell.click({button:'right'});await page.getByRole('menuitem',{name:'设为 NULL',exact:true}).click();expect((await inspect()).values).toEqual([{column:'name',value:null}]);
 await cell.dblclick();await input.press('Backspace');await input.press('Enter');expect((await inspect()).values).toEqual([{column:'name',value:''}]);
 await cell.dblclick();await input.fill('NULL');await input.press('Enter');expect((await inspect()).values).toEqual([{column:'name',value:'NULL'}]);
 await cell.click({button:'right'});await page.getByRole('menuitem',{name:'使用数据库默认值',exact:true}).click();expect((await inspect()).values).toEqual([]);
 expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
});

test('the submit toolbar stages the focused cell before preparing its preview',async({page})=>{
 await open(page);await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();await page.getByRole('textbox',{name:'编辑 name',exact:true}).fill('from inline');
 await page.getByRole('button',{name:'提交更改',exact:true}).click();const modal=page.getByRole('dialog',{name:'预览待提交更改'});await expect(modal.getByRole('textbox',{name:'待提交 SQL'})).toHaveValue(/from inline/);
 expect((await calls(page,'database_prepare_grid_edit')).at(-1).args.request.changes[0].values).toEqual([{column:'name',value:'from inline'}]);expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
});

for(const theme of ['light','dark'])test(`${theme}: scrolling retains the inline editor with a bounded row DOM`,async({page})=>{
 await page.setViewportSize({width:1050,height:760});await open(page,`editableLarge=1&theme=${theme}`);
 await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();const input=page.getByRole('textbox',{name:'编辑 name',exact:true});await input.fill('kept while scrolling');
 const grid=page.getByRole('grid',{name:'查询结果'});await grid.evaluate(el=>el.scrollTop=el.scrollHeight);
 await expect(input).toHaveCount(1);await expect(input).toHaveValue('kept while scrolling');expect(await grid.getByRole('row').count()).toBeLessThan(40);
 await grid.evaluate(el=>el.scrollTop=0);await expect(input).toBeVisible();await expect(input).toBeFocused();
 expect(await input.evaluate(el=>el.scrollHeight<=el.clientHeight)).toBe(true);
 await page.screenshot({path:join(tmpdir(),`dssh-grid-inline-${theme}.png`),animations:'disabled'});
 await input.press('Enter');await expect(page.getByRole('gridcell',{name:'kept while scrolling',exact:true})).toBeVisible();expect(await calls(page,'database_execute_grid_edit')).toHaveLength(0);
});

test('inline multiline text and composition Enter preserve text before backward Tab saves it',async({page})=>{
 await open(page);await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();const input=page.getByRole('textbox',{name:'编辑 name',exact:true});
 await input.fill('first');await input.press('End');await input.press('Shift+Enter');await input.pressSequentially('second');await expect(input).toHaveValue('first\nsecond');
 await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true});await expect(input).toBeFocused();
 await input.press('Shift+Tab');await expect(input).toHaveCount(0);await expect(page.getByRole('gridcell',{name:'1',exact:true})).toHaveAttribute('aria-selected','true');
 await page.getByRole('button',{name:'预览待提交更改',exact:true}).click();await expect(page.getByRole('dialog',{name:'预览待提交更改'})).toBeVisible();
 expect((await calls(page,'database_prepare_grid_edit')).at(-1).args.request.changes[0].values).toEqual([{column:'name',value:'first\nsecond'}]);expect(await calls(page,'database_execute_query')).toHaveLength(1);
});
