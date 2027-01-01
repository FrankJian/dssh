import {editorAction} from './editorActions.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,expect} from '@playwright/test';
async function connect(page){await page.goto('/tests/database/index.html?savedPassword=1');await page.getByRole('button',{name:'连接',exact:true}).first().click();await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();}
async function drag(page,separator,delta){const box=await separator.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+delta,box.y+box.height/2,{steps:4});}
test('workbench splitter cancels pointer previews, saves only committed geometry and isolates windows',async({page})=>{
 await connect(page);const separator=page.getByRole('separator',{name:'调整数据库资源管理器宽度'});
 await drag(page,separator,40);await expect(separator).toHaveAttribute('aria-valuenow','300');await page.keyboard.press('Escape');await page.mouse.up();await expect(separator).toHaveAttribute('aria-valuenow','260');
 expect(await page.evaluate(()=>localStorage.getItem('dssh.database.workbenchGeometry.v1.main'))).toBe(null);
 await drag(page,separator,35);await page.mouse.up();await expect(separator).toHaveAttribute('aria-valuenow','295');
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.database.workbenchGeometry.v1.main')))).toEqual({sidebar:295,tableTop:240});
 await page.reload();await expect(separator).toHaveAttribute('aria-valuenow','295');
 await page.goto('/tests/database/index.html?scope=detached');await expect(separator).toHaveAttribute('aria-valuenow','260');
});
test('explorer loads expanded structure on demand without executing Console or table rows',async({page})=>{
 await connect(page);const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_catalog'&&call.args.request.query.section==='objects').length)).toBe(0);
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();await tree.getByRole('button',{name:'public',exact:true}).click();await tree.getByRole('button',{name:'展开 orders 结构',exact:true}).click();
 await expect(tree.locator('.database-tree-property-name').getByText('id',{exact:true})).toBeVisible();await expect(tree.getByRole('button',{name:'表',exact:true})).toBeVisible();await expect(tree.getByRole('button',{name:'列',exact:true})).toBeVisible();await expect(tree.getByRole('button',{name:'键',exact:true})).toBeVisible();await expect(tree.getByRole('button',{name:'索引',exact:true})).toBeVisible();await expect(tree.locator('.database-tree-property-name').getByText('orders_pkey',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query'||call.command==='database_browse').length)).toBe(0);
});
test('geometry storage failure keeps SQL and the current pane usable',async({page})=>{
 await connect(page);await page.evaluate(()=>{window.databaseFixture.setSql('SELECT geometry_draft;');const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('dssh.database.workbenchGeometry.'))throw new Error('synthetic storage failure');return original.call(this,key,value);};});
 const separator=page.getByRole('separator',{name:'调整数据库资源管理器宽度'});await separator.focus();await page.keyboard.press('ArrowRight');await expect(separator).toHaveAttribute('aria-valuenow','276');await expect(page.locator('.database-workbench-main > .database-error[role=alert]')).toContainText('工作台尺寸保存失败');
 expect(await page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');return (await loadMonaco()).editor.getModels()[0].getValue();})).toBe('SELECT geometry_draft;');
});

test('opening a table updates the existing last-object reference without executing Console SQL',async({page})=>{
 await connect(page);const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();await tree.getByRole('button',{name:'public',exact:true}).click();await tree.getByRole('button',{name:'order_view',exact:true}).click();
 await expect(page.getByRole('region',{name:'public.order_view 表标签'}).getByRole('grid')).toBeVisible();
 const tabs=page.getByRole('tablist',{name:'数据库操作标签'});await tabs.getByRole('tab',{name:/Console/}).click();await editorAction(page,'表数据/结构');await expect(tabs.getByRole('tab',{name:'order_view',exact:true})).toHaveAttribute('aria-selected','true');
 const saved=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_save_browse_state').at(-1).args);expect(saved).toEqual({profileId:'profile-0',schema:'public',table:'order_view'});
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query').length)).toBe(0);
});

test('Console picker switches locally, creates an independent session and opens history', async ({page}) => {
 await connect(page);
 const explorer = page.getByRole('complementary', {name:'数据库资源管理器'});
 const sessionCount = () => page.evaluate(() => window.databaseFixture.calls.filter(call => call.command === 'database_open_session').length);
 await explorer.locator('.database-tree-connection-name').first().dblclick();
 expect(await sessionCount()).toBe(1);
 await expect(page.getByRole('tablist',{name:'数据库操作标签'}).getByRole('tab')).toHaveCount(1);
 const trigger = explorer.getByRole('button', {name:'查询控制台', exact:true});
 await trigger.click();
 const picker = page.getByRole('dialog', {name:'查询控制台'});
 await expect(picker.getByRole('button', {name:'新建 Console', exact:true})).toBeFocused();
 await page.screenshot({path:join(tmpdir(),'dssh-console-picker.png'),animations:'disabled'});
 await picker.getByRole('button', {name:/Console 1/}).click();
 expect(await sessionCount()).toBe(1);
 await trigger.click();
 await picker.getByRole('button', {name:'新建 Console', exact:true}).click();
 await expect.poll(sessionCount).toBe(2);
 await expect(explorer.locator('.database-explorer__legend')).toHaveCount(0);
 const toolbar = page.getByRole('toolbar', {name:'Console 操作'});
 await toolbar.getByRole('button', {name:'查询历史', exact:true}).click();
 const history = page.getByRole('dialog', {name:'查询收藏与历史'});
 await expect(history.getByText('保存 SQL 正文到历史', {exact:true})).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(toolbar.getByRole('button', {name:'查询历史', exact:true})).toBeFocused();
});

test('narrow explorer separator changes the rendered width', async ({page}) => {
 await page.setViewportSize({width:560,height:740});
 await page.goto('/tests/database/index.html');
 const separator = page.getByRole('separator', {name:'调整数据库资源管理器宽度'});
 const explorer = page.getByRole('complementary', {name:'数据库资源管理器'});
 await separator.focus();
 await page.keyboard.press('ArrowLeft');
 const before = (await explorer.boundingBox()).width;
 await page.keyboard.press('ArrowLeft');
 await expect.poll(async () => (await explorer.boundingBox()).width).toBe(before - 16);
});


test('Console main toolbar contains only execution, plan, history and stop',async({page})=>{
 await connect(page);
 const toolbar=page.getByRole('toolbar',{name:'Console 操作'});
 const actions=toolbar.getByRole('group',{name:'查询执行',exact:true});
 expect(await actions.getByRole('button').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))).toEqual(['运行选区 / 脚本','查看计划','查询历史','取消']);
 for(const label of ['运行当前语句','执行分析','格式化','查询库','保存收藏','对象浏览器','表数据/结构']){
   await expect(toolbar.getByRole('button',{name:label,exact:true})).toHaveCount(0);
 }
 await page.screenshot({path:join(tmpdir(),'dssh-console-minimal-toolbar.png'),animations:'disabled'});
 await page.setViewportSize({width:720,height:800});
 await page.evaluate(async()=>{
   document.documentElement.dataset.theme='light';
   const {appPaletteTokens}=await import('/src/theme/appPalette.ts');
   for(const [name,value]of Object.entries(appPaletteTokens('#936ac4','light')))document.documentElement.style.setProperty(name,value);
 });
 await expect(actions).toBeInViewport();
 await page.screenshot({path:join(tmpdir(),'dssh-console-minimal-toolbar-narrow.png'),animations:'disabled'});
});

test('explorer snap collapses through the rail and preserves the committed width', async ({page}) => {
  await page.goto('/tests/database/index.html?rail');
  const separator = page.getByRole('separator', {name:'调整数据库资源管理器宽度'});
  const toggle = page.locator('[data-sidebar-details-toggle]');
  await separator.press('ArrowRight');
  await expect(separator).toHaveAttribute('aria-valuenow', '276');
  await drag(page,separator,-200);
  await expect(separator).toHaveAttribute('aria-valuenow', '0');
  await page.mouse.up();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  await expect(separator).toHaveCount(0);
  await toggle.click();
  await expect(separator).toHaveAttribute('aria-valuenow', '276');
});
