import {test,expect} from '@playwright/test';import {join} from 'node:path';import {tmpdir} from 'node:os';
async function connect(page,params=''){await page.goto(`/tests/database/index.html?savedPassword=1${params}`);await page.getByRole('button',{name:'连接',exact:true}).first().click();await expect(page.locator('.database-sql-editor .monaco-editor').first()).toBeVisible();}
async function calls(page,command){return page.evaluate(command=>window.databaseFixture.calls.filter(call=>call.command===command),command);}
const splitter=page=>page.getByRole('separator',{name:'调整数据库输出高度',exact:true});
async function models(page){return page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');return (await loadMonaco()).editor.getModels().filter(model=>model.uri.authority==='dssh-database').map(model=>({uri:model.uri.toString(),sql:model.getValue()}));});}
test('output splitter reverses height, persists geometry, and cancels pointer drags',async({page})=>{
 await connect(page);await page.evaluate(()=>window.databaseFixture.setSql('SELECT synthetic_layout_private;'));const handle=page.getByRole('separator',{name:'调整数据库输出高度',exact:true});
 await handle.focus();await page.keyboard.press('Home');await expect(handle).toHaveAttribute('aria-valuenow','0');await page.keyboard.press('ArrowUp');await expect(handle).toHaveAttribute('aria-valuenow','16');
 let bar=await handle.boundingBox();await page.mouse.move(bar.x+20,bar.y+bar.height/2);await page.mouse.down();await page.mouse.move(bar.x+20,bar.y-80,{steps:10});await page.mouse.up();const value=Number(await handle.getAttribute('aria-valuenow'));expect(value).toBeGreaterThan(90);
 const stored=await page.evaluate(()=>localStorage.getItem('dssh.database.workbenchGeometry.v1.main'));expect(JSON.parse(stored).tableTop).toBe(value);expect(stored).not.toContain('synthetic_layout_private');
 bar=await handle.boundingBox();await page.mouse.move(bar.x+20,bar.y+bar.height/2);await page.mouse.down();await page.mouse.move(bar.x+20,bar.y+40,{steps:6});await page.keyboard.press('Escape');await page.mouse.up();await expect(handle).toHaveAttribute('aria-valuenow',String(value));expect((await models(page))[0].sql).toBe('SELECT synthetic_layout_private;');
});
test('output geometry restores without restoring SQL or sessions and stays window-local',async({page})=>{
 await connect(page);const handle=page.getByRole('separator',{name:'调整数据库输出高度',exact:true});await handle.focus();await page.keyboard.press('Home');await page.reload();expect(await calls(page,'database_open_session')).toHaveLength(0);await page.getByRole('button',{name:'连接',exact:true}).first().click();await expect(handle).toHaveAttribute('aria-valuenow','0');expect((await models(page))[0].sql).toBe('');
 await connect(page,'&scope=other-window');await expect(handle).toHaveAttribute('aria-valuenow','240');
});
for(const theme of ['light','dark'])test(`${theme}: unified SQL tab preserves model, results and assistant across surface and dock changes`,async({page})=>{
 await connect(page,`&unified=1&theme=${theme}`);const tab=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/});await expect(tab).toHaveAttribute('aria-selected','true');await page.evaluate(()=>window.databaseFixture.setSql('SELECT 123;'));await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();await expect(page.getByRole('grid')).toBeVisible();const before=await models(page);await page.locator('.database-grid-scroll').evaluate(el=>{el.scrollTop=480;el.scrollLeft=500;});await page.getByRole('gridcell',{name:'r18:c6',exact:true}).click();await page.keyboard.press('Shift+ArrowRight');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const selection=await page.locator('[role=gridcell][aria-selected=true]').allTextContents();expect(selection).toHaveLength(2);const scroll=await page.locator('.database-grid-scroll').evaluate(el=>({top:el.scrollTop,left:el.scrollLeft}));expect(scroll.top).toBeGreaterThan(0);expect(scroll.left).toBeGreaterThan(0);await page.evaluate(()=>window.databaseRetainedNodes={assistant:document.querySelector('[data-testid="assistant-instance"]'),terminal:document.querySelector('[data-testid="terminal-instance"]'),editor:document.querySelector('.database-sql-editor')});
 await page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:'Terminal',exact:true}).click();await expect(page.getByTestId('terminal-instance')).toBeVisible();await page.getByLabel('助手草稿').fill('Keep edited assistant');await page.getByRole('button',{name:'移动助手'}).click();await page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:'SFTP',exact:true}).click();await expect(page.getByTestId('sftp-instance')).toBeVisible();await tab.click();await expect(page.getByRole('grid')).toBeVisible();expect(await models(page)).toEqual(before);await expect.poll(()=>page.locator('[role=gridcell][aria-selected=true]').allTextContents()).toEqual(selection);await expect.poll(()=>page.locator('.database-grid-scroll').evaluate(el=>({top:el.scrollTop,left:el.scrollLeft}))).toEqual(scroll);expect(await calls(page,'database_open_session')).toHaveLength(1);expect(await calls(page,'database_execute_query')).toHaveLength(1);await expect(page.getByLabel('助手草稿')).toHaveValue('Keep edited assistant');expect(await page.evaluate(()=>Object.entries(window.databaseRetainedNodes).every(([key,node])=>node.isConnected&&node===document.querySelector(key==='assistant'?'[data-testid="assistant-instance"]':key==='terminal'?'[data-testid="terminal-instance"]':'.database-sql-editor')))).toBe(true);
 await page.evaluate(async()=>{const {appPaletteTokens}=await import('/src/theme/appPalette.ts');for(const [name,value]of Object.entries(appPaletteTokens('#936ac4',document.documentElement.dataset.theme)))document.documentElement.style.setProperty(name,value);});await page.setViewportSize({width:680,height:800});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const grip=await splitter(page).locator('span').boundingBox();const pane=await page.locator('.database-workspace-output').boundingBox();expect(Math.abs(grip.x+grip.width/2-(pane.x+pane.width/2))).toBeLessThan(4);await page.screenshot({path:join(tmpdir(),`dssh-database-unified-${theme}.png`),animations:'disabled'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('unified rename, duplication and guarded close keep each SQL session independent',async({page})=>{
 await connect(page,'&unified=1');await page.evaluate(()=>window.databaseFixture.setSql('SELECT duplicate_snapshot;'));let source=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/}).first();await source.click({button:'right'});await expect(page.getByRole('menuitem',{name:'拆分为独立窗口'})).toBeVisible();await page.getByRole('menuitem',{name:'修改标签名称'}).click();await source.getByRole('textbox',{name:'标签名称'}).fill('Review query');await page.keyboard.press('Enter');source=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Review query/});await expect(source).toBeVisible();await source.dblclick();await expect.poll(async()=>(await models(page)).length).toBe(2);const all=await models(page);expect(all.map(item=>item.sql)).toEqual(['SELECT duplicate_snapshot;','SELECT duplicate_snapshot;']);expect(await calls(page,'database_open_session')).toHaveLength(2);expect(await calls(page,'database_execute_query')).toHaveLength(0);
 await source.hover();await source.getByRole('button',{name:/关闭/}).click();const dialog=page.getByRole('dialog',{name:'关闭 SQL 会话'});await dialog.getByRole('button',{name:'取消',exact:true}).click();expect(await calls(page,'database_close_session')).toHaveLength(0);expect(await models(page)).toHaveLength(2);await source.hover();await source.getByRole('button',{name:/关闭/}).click();await dialog.getByRole('button',{name:'关闭会话',exact:true}).click();await expect(source).toHaveCount(0);expect(await models(page)).toHaveLength(1);expect((await models(page))[0].sql).toBe('SELECT duplicate_snapshot;');expect((await calls(page,'database_close_session'))[0].args.target.sessionId).toBe('session-0');
});

test('running or transactional SQL tabs do not offer a cross-window move',async({page})=>{
 await connect(page,'&unified=1&hold=1&transaction=1');await page.evaluate(()=>window.databaseFixture.setSql('SELECT detach_guard;'));
 let tab=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/});
 await tab.click({button:'right'});await expect(page.getByRole('menuitem',{name:'拆分为独立窗口'})).toHaveCount(0);await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 tab=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/查询正在运行/});await expect(tab).toBeVisible();
 await tab.click({button:'right'});await expect(page.getByRole('menuitem',{name:'拆分为独立窗口'})).toHaveCount(0);await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'取消',exact:true}).click();await expect(page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/查询正在运行/})).toHaveCount(0);
 expect(await calls(page,'database_prepare_handoff')).toHaveLength(0);
});
test('unified running state cannot be mistaken for a safe close',async({page})=>{
 await connect(page,'&unified=1&hold=1');await page.evaluate(()=>window.databaseFixture.setSql('SELECT wait_for_cancel;'));await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();const tab=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/查询正在运行/});await expect(tab).toBeVisible();await tab.hover();await tab.getByRole('button',{name:/关闭/}).click();await expect(page.locator('.database-workbench-main > .database-error[role=alert]')).toContainText('会话仍在处理当前任务');expect(await calls(page,'database_close_session')).toHaveLength(0);await page.getByRole('button',{name:'取消',exact:true}).click();await expect(page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/查询正在运行/})).toHaveCount(0);expect(await calls(page,'database_cancel_query')).toHaveLength(1);expect((await models(page))[0].sql).toBe('SELECT wait_for_cancel;');
});
test('SQL tabs reorder among other kinds and bulk close keeps cancelled drafts',async({page})=>{
 await connect(page,'&unified=1');await page.evaluate(()=>window.databaseFixture.setSql('SELECT bulk_original;'));const source=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/}).first();await source.dblclick();await expect.poll(async()=>(await models(page)).length).toBe(2);await source.dblclick();await expect.poll(async()=>(await models(page)).length).toBe(3);
 const from=await source.boundingBox(),target=await page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:'Terminal',exact:true}).boundingBox();await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();await page.mouse.move(target.x+target.width*.2,target.y+target.height/2,{steps:16});await page.mouse.up();await expect(page.getByRole('tab').first()).toHaveAttribute('data-tab-id','database:session-0');
 await source.click({button:'right'});await expect(page.getByRole('menuitem',{name:'关闭当前连接的所有窗口'})).toHaveCount(0);await page.getByRole('menuitem',{name:'关闭其他标签'}).click();const dialog=page.getByRole('dialog',{name:'关闭 SQL 会话'});await expect(dialog).toContainText('副本 1');await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toContainText('副本 2');await dialog.getByRole('button',{name:'关闭会话',exact:true}).click();await expect(dialog).toHaveCount(0);await expect.poll(async()=>(await models(page)).length).toBe(2);const closed=await calls(page,'database_close_session');expect(closed).toHaveLength(1);expect(closed[0].args.target.sessionId).toBe('session-2');expect((await models(page)).every(item=>item.sql==='SELECT bulk_original;')).toBe(true);
});
test('SQL edited while a close confirmation is open must be confirmed again',async({page})=>{
 await connect(page,'&unified=1');await page.evaluate(()=>window.databaseFixture.setSql('SELECT before_close;'));const tab=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/});await tab.hover();await tab.getByRole('button',{name:/关闭/}).click();const dialog=page.getByRole('dialog',{name:'关闭 SQL 会话'});await expect(dialog).toBeVisible();await page.evaluate(()=>window.databaseFixture.setSql('SELECT changed_after_prompt;'));await dialog.getByRole('button',{name:'关闭会话',exact:true}).click();await expect(page.locator('.database-workbench-main > .database-error[role=alert]')).toContainText('SQL 已变化');expect(await calls(page,'database_close_session')).toHaveLength(0);expect((await models(page))[0].sql).toBe('SELECT changed_after_prompt;');
});

test('dragging output to the bottom hides it without discarding results or the SQL draft',async({page})=>{
 await connect(page,'&theme=light&editableResult=1');
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT * FROM orders;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 const output=page.locator('.database-workspace-output');
 const cell=output.getByRole('gridcell',{name:'alice',exact:true});
 await expect(cell).toBeVisible();
 const handle=splitter(page);
 const bottom=(await output.boundingBox()).y+(await output.boundingBox()).height;
 const drag=async y=>{
   const bar=await handle.boundingBox();
   await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);
   await page.mouse.down();
   await page.mouse.move(bar.x+bar.width/2,y,{steps:8});
   await page.mouse.up();
 };
 await drag(bottom-1);
 await expect(handle).toHaveAttribute('aria-valuenow','0');
 await expect(output).toBeHidden();
 await expect(handle).toBeVisible();
 const bar=await handle.boundingBox();
 expect(Math.abs(bar.y+bar.height-bottom)).toBeLessThan(2);
 await drag(bottom-220);
 await expect(cell).toBeVisible();
 await handle.press('Home');
 await expect(output).toBeHidden();
 await handle.dblclick();
 await expect(handle).toHaveAttribute('aria-valuenow','240');
 await expect(cell).toBeVisible();
 expect((await models(page))[0].sql).toBe('SELECT * FROM orders;');
 expect(await calls(page,'database_execute_query')).toHaveLength(1);
});

async function openOrders(page){
 const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();
 await tree.getByRole('button',{name:'public',exact:true}).click();
 await tree.getByRole('button',{name:'orders',exact:true}).click();
 const table=page.getByRole('region',{name:'public.orders 表标签'});
 await expect(table.getByRole('grid')).toBeVisible();
 return {tree,table,ops:page.getByRole('tablist',{name:'数据库操作标签'})};
}
test('closing Console keeps tables and pagination until last table releases the session',async({page})=>{
 await connect(page,'&browseLarge=1');
 const {tree,table,ops}=await openOrders(page);
 await table.getByRole('button',{name:'加载下一页',exact:true}).click();
 await expect(table.getByLabel('分页状态')).toContainText('第 2 页');
 await tree.getByRole('button',{name:'order_view',exact:true}).click();
 await ops.getByRole('tab',{name:/Console/}).click();
 await ops.getByRole('button',{name:'关闭 Console Synthetic 0',exact:true}).click();
 await expect(ops.getByRole('tab',{name:/Console/})).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(table.getByLabel('分页状态')).toContainText('第 2 页');
 await ops.getByRole('button',{name:'关闭表 orders',exact:true}).click();
 await expect(ops.getByRole('tab',{name:'order_view'})).toHaveAttribute('aria-selected','true');
 expect(await calls(page,'database_close_session')).toHaveLength(0);
 await ops.getByRole('button',{name:'关闭表 order_view',exact:true}).click();
 await expect(ops.getByRole('tab')).toHaveCount(0);
 expect(await calls(page,'database_close_session')).toHaveLength(1);
});
test('closing Console via unified tab protects drafts and allows generating SQL from retained table',async({page})=>{
 await connect(page,'&unified=1');
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT old_draft;'));
 const {table}=await openOrders(page);
 const source=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/});
 for(const name of ['取消','关闭 Console']){
  await source.hover();
  await source.getByRole('button',{name:/关闭/}).click();
  await page.getByRole('dialog',{name:'关闭 Console'}).getByRole('button',{name,exact:true}).click();
  if(name==='取消')expect((await models(page))[0].sql).toContain('old_draft');
 }
 await expect(source).toHaveCount(0);
 await table.getByRole('button',{name:'生成 SELECT',exact:true}).click();
 await expect(source).toBeVisible();
 await expect.poll(async()=>(await models(page))[0]?.sql.trim()).toBe('SELECT "id", "name" FROM "public"."orders";');
 expect(await calls(page,'database_open_session')).toHaveLength(1);
});
test('closing Console cannot leave an open transaction behind a table',async({page})=>{
 await connect(page,'&transaction=1');
 const {ops}=await openOrders(page);
 await ops.getByRole('button',{name:'关闭 Console Synthetic 0',exact:true}).click();
 await expect(page.getByText(/当前事务尚未结束，请先提交或回滚/)).toBeVisible();
 await expect(ops.getByRole('tab',{name:/Console/})).toBeVisible();
 expect(await calls(page,'database_close_session')).toHaveLength(0);
});
test('closing Console leaves a table-only session covered by window cleanup',async({page})=>{
 await connect(page,'&unified=1');
 await openOrders(page);
 const source=page.getByRole('tablist',{name:'工作区标签',exact:true}).getByRole('tab',{name:/Synthetic 0/});
 await source.hover();
 await source.getByRole('button',{name:/关闭/}).click();
 await expect(source).toHaveCount(0);
 expect(await page.evaluate(()=>window.databaseWindowFixture.prepare())).toBe(true);
 await page.evaluate(()=>window.databaseWindowFixture.commit());
 expect(await calls(page,'database_close_session')).toHaveLength(1);
});
