import {editorAction} from './editorActions.mjs';
import {test,expect} from "@playwright/test";
import {join} from "node:path";
import {tmpdir} from "node:os";

async function openObjects(page){
 await page.goto('/tests/database/index.html');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await editorAction(page,'对象浏览器');
 const objects=page.getByRole('dialog',{name:'数据库对象'});
 await expect(objects).toBeVisible();
 await objects.getByRole('button',{name:/orders/}).first().click();
 await expect(objects.getByRole('table',{name:'外键'})).toContainText('orders_parent');
 return objects;
}

test('relation graph reads real foreign keys, shows a bounded node/edge count, and opens linked rows',async({page})=>{
 await openObjects(page);
 await page.getByRole('button',{name:'关系图',exact:true}).click();
 const graph=page.getByRole('dialog',{name:'关系图'});
 await expect(graph).toBeVisible();
 await expect(graph).toContainText('/100');
 await expect(graph).toContainText('/300');
 const canvas=graph.getByRole('application',{name:'数据库关系图'});
 await expect(canvas.getByRole('img',{name:'数据库表和外键'})).toBeVisible();
 await expect(canvas.getByRole('img',{name:'关系图小地图'})).toBeVisible();
 // The edge is keyboard-focusable and selecting it reveals the composite key.
 const edge=canvas.getByRole('button',{name:'外键 orders_parent'}).first();
 await expect(edge).toBeVisible();
 await edge.focus();
 await page.keyboard.press('Enter');
 await expect(graph).toContainText('orders_parent');
 await expect(graph.getByRole('region',{name:'选中的外键'})).toContainText('id');
 // Mapping controls remain reachable and the minimap stays visible after
 // zooming out to detail-reduced mode.
 await graph.getByRole('button',{name:'适合视图',exact:true}).click();
 await graph.getByRole('button',{name:'定位当前表',exact:true}).click();
 await graph.getByRole('button',{name:'缩小',exact:true}).click();
 await expect(graph.getByRole('button',{name:/orders/}).first()).toBeVisible();
 await expect(canvas.getByRole('img',{name:'关系图小地图'})).toBeVisible();
 await page.screenshot({path:join(tmpdir(),'dssh-database-relation.png'),animations:'disabled'});
 await graph.getByRole('button',{name:'插入 JOIN 预览',exact:true}).click();
 await expect(graph).not.toBeVisible();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toContainText('JOIN');
});

test('relation graph reports no inferred edges when foreign-key metadata is empty',async({page})=>{
 await page.goto('/tests/database/index.html?relationEmpty=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await editorAction(page,'对象浏览器');
 const objects=page.getByRole('dialog',{name:'数据库对象'});
 await objects.getByRole('button',{name:/orders/}).first().click();
 await expect(objects.getByRole('table',{name:'外键'})).toHaveCount(0);
 await page.getByRole('button',{name:'关系图',exact:true}).click();
 const graph=page.getByRole('dialog',{name:'关系图'});
 await expect(graph).toContainText('没有可读取的真实外键');
 await expect(graph).not.toContainText('orders_parent');
});

test('closing while background layout is pending never publishes stale geometry',async({page})=>{
 await page.addInitScript(()=>{
  const NativeWorker=window.Worker;
  window.Worker=class extends EventTarget{
   constructor(url,options){
    super();
    this.inner=new NativeWorker(url,options);
    this.inner.onmessage=event=>setTimeout(()=>this.dispatchEvent(new MessageEvent('message',{data:event.data})),1200);
    this.inner.onerror=event=>this.dispatchEvent(new ErrorEvent('error',{message:event.message}));
   }
   postMessage(value){this.inner.postMessage(value);}
   terminate(){this.inner.terminate();}
  };
 });
 await page.goto('/tests/database/index.html');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const connectDialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await connectDialog.getByLabel('本次密码').fill('synthetic-only');
 await connectDialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await editorAction(page,'对象浏览器');
 const objects=page.getByRole('dialog',{name:'数据库对象'});
 await objects.getByRole('button',{name:/orders/}).first().click();
 await expect(objects.getByRole('table',{name:'外键'})).toContainText('orders_parent');
 await page.getByRole('button',{name:'关系图',exact:true}).click();
 const graph=page.getByRole('dialog',{name:'关系图'});
 await expect(graph).toBeVisible();
 await expect(graph.getByText('正在后台计算关系图布局…')).toBeVisible();
 await graph.getByRole('button',{name:'关闭',exact:true}).last().click();
 await expect(graph).toHaveCount(0);
 const before=await page.evaluate(()=>JSON.stringify(localStorage.getItem('dssh.database.relation.v1.main.profile-0.public.orders')));
 await page.waitForTimeout(1600);
 expect(await page.evaluate(()=>JSON.stringify(localStorage.getItem('dssh.database.relation.v1.main.profile-0.public.orders')))).toBe(before);
});

test('relation graph caps a large schema and stays interactive in both themes',async({page})=>{
 for(const theme of ['light','dark']){
  await page.goto(`/tests/database/index.html?relationLarge=1&theme=${theme}`);
  await page.getByRole('button',{name:'连接',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
  await dialog.getByLabel('本次密码').fill('synthetic-only');
  await dialog.getByRole('button',{name:'连接',exact:true}).click();
  await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
  await editorAction(page,'对象浏览器');
  const objects=page.getByRole('dialog',{name:'数据库对象'});
  await objects.getByRole('button',{name:'large_000'}).click();
  await expect(objects.getByRole('table',{name:'外键'})).toContainText('large_000_a');
  await page.getByRole('button',{name:'关系图',exact:true}).click();
  const graph=page.getByRole('dialog',{name:'关系图'});
  await expect(graph).toContainText('100/100 个表');
  await expect(graph).toContainText('300/300 条外键');
  await expect(graph).toContainText('已截断');
  await expect(graph.getByRole('button',{name:'large_000，已展开外键',exact:true})).toBeVisible();
  const canvas=graph.getByRole('application',{name:'数据库关系图'});
  await expect(canvas.getByRole('img',{name:'关系图小地图'})).toBeVisible();
  await canvas.focus();
  await expect(canvas).toBeFocused();
  await expect(canvas.getByRole('button',{name:'large_000，已展开外键',exact:true})).toBeVisible();
  const edge=canvas.getByRole('button',{name:'外键 large_000_a'}).first();
  await edge.focus();
  await page.keyboard.press('Enter');
  await expect(graph.getByRole('region',{name:'选中的外键'})).toContainText('large_000');
  await graph.getByRole('button',{name:'适合视图',exact:true}).click();
  await graph.getByRole('button',{name:'放大',exact:true}).click();
  await graph.getByRole('button',{name:'缩小',exact:true}).click();
  await graph.getByRole('button',{name:'定位当前表',exact:true}).click();
  await expect(graph.getByRole('button',{name:/large_000/}).first()).toBeVisible();
  await page.screenshot({path:join(tmpdir(),`dssh-database-relation-large-${theme}.png`),animations:'disabled'});
  // The relation dialog must not introduce a page-level horizontal overflow,
  // even when the large schema triggers the toolbar and canvas together.
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await graph.getByRole('button',{name:'关闭',exact:true}).last().click();
  await expect(graph).not.toBeVisible();
 }
});

test('command-palette object selection opens the in-tab structure view',async({page})=>{
 await page.goto('/tests/database/index.html?unified=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await editorAction(page,'对象浏览器');
 const objects=page.getByRole('dialog',{name:'数据库对象'});
 await objects.getByRole('button',{name:/orders/}).first().click();
 await expect(objects.getByRole('table',{name:'外键'})).toContainText('orders_parent');
 await objects.getByRole('button',{name:'关闭',exact:true}).last().click();
 // The palette/object action calls the pane's openObject path; exercise it
 // from the unified workspace fixture rather than relying on modal closing.
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('dssh:database-open',{detail:{kind:'object',schema:'public',table:'orders'}})));
 const view=page.getByRole('region',{name:'public.orders 表标签'});
 await view.getByRole('button',{name:'表结构',exact:true}).click();
 await expect(view).toBeVisible();
 await expect(view.getByRole('table',{name:'列结构'})).toContainText('id');
 await expect(view.getByRole('button',{name:'插入 SELECT',exact:true})).toBeEnabled();
 await view.getByRole('button',{name:'插入 SELECT',exact:true}).click();
 await expect(page.getByRole('tablist',{name:'数据库操作标签'}).getByRole('tab',{name:/Console/})).toHaveAttribute('aria-selected','true');
});

test('a result row opens the referenced table with every bound key value',async({page})=>{
 await page.goto('/tests/database/index.html?relationRow=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT id FROM orders;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 const grid=page.getByRole('grid',{name:'查询结果'});
 await expect(grid).toBeVisible();
 await grid.focus();
 await page.keyboard.press('Space').catch(()=>{});
 await grid.getByRole('gridcell',{name:'9007199254740993',exact:true}).click();
 await page.getByRole('button',{name:'结果表格选项',exact:true}).click();
 const action=page.getByRole('menuitem',{name:'打开关联行',exact:true});
 await expect(action).toBeEnabled();
 await action.click();
 const view=page.getByRole('region',{name:'public.parent 表标签'});
 const filterButton=view.getByRole('button',{name:/过滤与排序/});
 await filterButton.click();
 await expect(view).toBeVisible();
 const filter=view.getByLabel('过滤值 1');
 await expect(filter).toHaveValue('9007199254740993');
 await expect.poll(async()=>{
  const browseCalls=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_browse').length);
  return browseCalls;
 }).toBeGreaterThan(0);
 const request=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_browse').at(-1)?.args?.request);
 expect(request.table).toBe('parent');
 expect(request.filters[0]).toEqual({column:'id',op:'eq',value:'9007199254740993'});
});

test('structure detail drawer opens on demand, restores per window and returns focus',async({page})=>{
 await page.goto('/tests/database/index.html?unified=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('dssh:database-open',{detail:{kind:'object',schema:'public',table:'orders'}})));
 const view=page.getByRole('region',{name:'public.orders 表标签'});
 await view.getByRole('button',{name:'表结构',exact:true}).click();
 await expect(view).toBeVisible();
 await expect(view.getByRole('complementary',{name:'对象详情'})).toHaveCount(0);
 const trigger=view.getByRole('button',{name:'详情',exact:true});
 await trigger.click();
 const drawer=view.getByRole('complementary',{name:'对象详情'});
 await expect(drawer).toBeVisible();
 await expect(drawer.getByRole('table',{name:'索引详情'})).toContainText('orders_pkey');
 expect(await page.evaluate(()=>localStorage.getItem('dssh.database.objectDetail.v1'))).toBe('open');
 await drawer.getByRole('button',{name:'关闭详情',exact:true}).click();
 await expect(drawer).toHaveCount(0);
 await expect(view.getByRole('button',{name:'详情',exact:true})).toBeFocused();
 expect(await page.evaluate(()=>localStorage.getItem('dssh.database.objectDetail.v1'))).toBe('closed');
});

test('opening a linked row in another schema selects that table after the directory reloads',async({page})=>{
 await page.goto('/tests/database/index.html?relationCrossSchema=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});
 await dialog.getByLabel('本次密码').fill('synthetic-only');
 await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await editorAction(page,'对象浏览器');
 const objects=page.getByRole('dialog',{name:'数据库对象'});
 await objects.getByRole('button',{name:/orders/}).first().click();
 await expect(objects.getByRole('table',{name:'外键'})).toContainText('orders_customer');
 await page.getByRole('button',{name:'关系图',exact:true}).click();
 const graph=page.getByRole('dialog',{name:'关系图'});
 await graph.getByRole('button',{name:'外键 orders_customer'}).first().focus();
 await page.keyboard.press('Enter');
 await graph.getByRole('button',{name:'打开关联行',exact:true}).click();
 // The schema changes from public to sales; the linked table must be
 // selected only after its new directory page has loaded.
 await expect(objects.getByRole('heading',{name:'customers',exact:true})).toBeVisible();
 await expect(objects).toContainText('已从关系图定位关联表');
});
