import {test,expect} from '@playwright/test';
import {join} from 'node:path';import {tmpdir} from 'node:os';
async function open(page,extra=''){
 await page.goto(`/tests/database/index.html?savedPassword=1&editableResult=1&${extra}`);
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT * FROM public.orders;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect(page.getByRole('button',{name:'添加行',exact:true})).toBeEnabled();
}
for(const theme of ['light','dark'])test(`${theme}: output spans explorer and editor, selection does not hide console, settings align`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewportSize({width:1280,height:860});await open(page,`theme=${theme}`);
 const tree=page.getByRole('complementary',{name:'数据库资源管理器'}),output=page.locator('.database-workspace-output>.database-query-output:visible');
 await tree.getByRole('button',{name:'已连接 Synthetic 0',exact:true}).click();await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await expect(page.getByRole('region',{name:'连接详情'})).toHaveCount(0);await expect(tree.getByRole('button',{name:'新建 Console',exact:true})).toHaveCount(0);
 const t=await tree.boundingBox(),o=await output.boundingBox(),w=await page.locator('.database-workspace').boundingBox();expect(Math.abs(t.x-o.x)).toBeLessThan(3);expect(Math.abs(o.width-(w.width-12))).toBeLessThan(3);expect(o.y).toBeGreaterThan(t.y+t.height);
 const gutter=page.getByRole('rowheader',{name:'1',exact:true});await gutter.click();await expect(page.locator('[role=row][aria-selected=true]')).toHaveCount(1);
 await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();const input=page.getByRole('textbox',{name:'编辑 name',exact:true});expect(await input.evaluate(el=>getComputedStyle(el).borderTopWidth)).toBe('1px');await input.press('Escape');
 await page.screenshot({animations:"disabled",path:join(tmpdir(),`dssh-refined-grid-${theme}.png`)});
 await tree.getByRole('button',{name:'连接管理',exact:true}).click();const dialog=page.getByRole('dialog',{name:'编辑数据库连接'});await expect(dialog).toBeVisible();await expect(dialog.getByText('数据源',{exact:true})).toBeVisible();await expect(dialog.getByRole('button',{name:'数据库环境'})).toHaveCount(0);await expect(dialog.getByRole('tab',{name:'常规'})).toHaveAttribute('aria-selected','true');
 await page.screenshot({animations:"disabled",path:join(tmpdir(),`dssh-refined-settings-${theme}.png`)});
 await dialog.getByRole('tab',{name:'SSH / SSL'}).click();await expect(dialog.getByRole('button',{name:'数据库 TLS'})).toContainText('加密并验证证书和主机名');await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await page.setViewportSize({width:540,height:720});await tree.getByRole('button',{name:'新建连接',exact:true}).click();await expect(page.getByRole('dialog',{name:'新建数据库连接'})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({animations:"disabled",path:join(tmpdir(),`dssh-refined-settings-narrow-${theme}.png`)});expect(errors).toEqual([]);
});
test('row numbers support drag, range, disjoint selection and atomic staged bulk deletion',async({page})=>{
 await open(page,'editableLarge=1');const number=n=>page.getByRole('rowheader',{name:String(n),exact:true});
 await number(1).click();await number(3).click({modifiers:['Control']});await expect(page.locator('[role=row][aria-selected=true]')).toHaveCount(2);
 await page.getByRole('button',{name:'删除行',exact:true}).click();await expect(page.locator('.database-grid-pending-delete')).toHaveCount(2);
 await page.getByRole('button',{name:'预览待提交更改',exact:true}).click();const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_prepare_grid_edit').at(-1).args.request);expect(request.changes.map(c=>c.original.find(f=>f.column==='id').value)).toEqual(['1','3']);await page.getByRole('dialog',{name:'预览待提交更改'}).getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:'还原所有更改',exact:true}).click();
 await number(2).click();await number(5).click({modifiers:['Shift']});await expect(page.locator('[role=row][aria-selected=true]')).toHaveCount(4);
 const a=await number(1).boundingBox(),b=await number(4).boundingBox();await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:8});await page.mouse.up();await expect(page.locator('[role=row][aria-selected=true]')).toHaveCount(4);
 await page.getByRole('button',{name:'删除行',exact:true}).click();await expect(page.locator('.database-grid-pending-delete')).toHaveCount(4);expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_grid_edit').length)).toBe(0);
});
test('loaded result sort and filter preserve original row identity for edits and deletion',async({page})=>{
 await open(page);await page.getByRole('button',{name:'排序 id',exact:true}).click();await expect(page.getByRole('columnheader').filter({has:page.getByRole('button',{name:'排序 id',exact:true})})).toHaveAttribute('aria-sort','ascending');await page.getByRole('button',{name:'排序 id',exact:true}).click();
 await expect.poll(async()=>page.getByRole('grid',{name:'查询结果'}).getByRole('gridcell').allTextContents()).toEqual(['2','bob','1','alice']);
 await page.getByRole('button',{name:'筛选 name',exact:true}).click();const filter=page.getByRole('dialog',{name:'筛选 · name'});await filter.getByRole('textbox').fill('ali');await filter.getByRole('button',{name:'应用',exact:true}).click();await expect(page.getByRole('grid',{name:'查询结果'}).getByRole('gridcell')).toHaveCount(2);
 await page.getByRole('rowheader',{name:'1',exact:true}).click();await page.getByRole('button',{name:'删除行',exact:true}).click();await page.getByRole('button',{name:'预览待提交更改',exact:true}).click();const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_prepare_grid_edit').at(-1).args.request);expect(request.changes[0].original.find(f=>f.column==='id').value).toBe('1');
});

test('full-width results retain query shortcuts while inline input never runs SQL',async({page})=>{
 await open(page);await page.getByRole('grid',{name:'查询结果'}).focus();await page.keyboard.press('ControlOrMeta+Enter');
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(2);
 await expect(page.getByRole('button',{name:'添加行',exact:true})).toBeEnabled();await page.getByRole('gridcell',{name:'alice',exact:true}).dblclick();await page.getByRole('textbox',{name:'编辑 name',exact:true}).fill('local edit');await page.keyboard.press('ControlOrMeta+Enter');
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(2);
});

test('an existing backend session opens its Console instead of the connection overview',async({page})=>{
 await page.goto('/tests/database/index.html?savedPassword=1&preexisting=1&unified=1');await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await expect(page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/})).toHaveAttribute('aria-selected','true');await expect(page.getByRole('region',{name:'连接详情'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_open_session').length)).toBe(0);
});

test('copy follows sorted and filtered display order and includes disjoint selected rows',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);await open(page);await page.getByRole('button',{name:'排序 id',exact:true}).click();await page.getByRole('button',{name:'排序 id',exact:true}).click();
 await expect.poll(()=>page.getByRole('grid',{name:'查询结果'}).getByRole('gridcell').allTextContents()).toEqual(['2','bob','1','alice']);
 await page.getByRole('grid',{name:'查询结果'}).focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.press('ControlOrMeta+c');await expect.poll(()=>page.evaluate(async()=>(await navigator.clipboard.readText()).replace(/\r\n/g,'\n'))).toBe('2\tbob\n1\talice');
 await page.getByRole('button',{name:'筛选 name',exact:true}).click();const filter=page.getByRole('dialog',{name:'筛选 · name'});await filter.getByRole('textbox').fill('ali');await filter.getByRole('button',{name:'应用',exact:true}).click();await expect(page.getByRole('grid',{name:'查询结果'}).getByRole('gridcell')).toHaveCount(2);
 await page.getByRole('grid',{name:'查询结果'}).focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.press('ControlOrMeta+c');await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('1\talice');
 await page.getByRole('button',{name:'筛选 name',exact:true}).click();await filter.getByRole('button',{name:'清除',exact:true}).click();await expect(page.getByRole('grid',{name:'查询结果'}).getByRole('gridcell')).toHaveCount(4);
 await page.getByRole('rowheader',{name:'1',exact:true}).click();await page.getByRole('rowheader',{name:'2',exact:true}).click({modifiers:['Control']});await page.keyboard.press('ControlOrMeta+c');await expect.poll(()=>page.evaluate(async()=>(await navigator.clipboard.readText()).replace(/\r\n/g,'\n'))).toBe('2\tbob\n1\talice');
});
