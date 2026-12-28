import {editorAction} from './editorActions.mjs';
import {test,expect} from '@playwright/test';
async function open(page){
 await page.goto('/tests/database/index.html');await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});await dialog.getByLabel('本次密码').fill('synthetic-only');await dialog.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
}
const modelValue=page=>page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');return (await loadMonaco()).editor.getModels().find(m=>m.uri.authority==='dssh-database')?.getValue();});
const setSql=(page,sql)=>page.evaluate(sql=>window.databaseFixture.setSql(sql),sql);
test('SQL dirty tracking does not serialize the draft on each edit', async ({ page }) => {
  await open(page);
  const reads = await page.evaluate(async () => {
    const { loadMonaco } = await import('/src/sftp/monacoLoader.ts');
    const monaco = await loadMonaco();
    const model = monaco.editor.getModels().find(m => m.uri.authority === 'dssh-database');
    const original = model.getValue;
    let count = 0;
    model.getValue = function (...args) { count++; return original.apply(this, args); };
    try {
      for (const text of 'SELECT 23;') {
        const end = model.getLineMaxColumn(1);
        model.applyEdits([{ range: new monaco.Range(1, end, 1, end), text }]);
      }
      return count;
    } finally {
      model.getValue = original;
    }
  });
  expect(reads).toBe(0);
  await page.getByRole('button', { name: '运行选区 / 脚本', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.databaseFixture.calls.find(c => c.command === 'database_execute_query')?.args.request.sql)).toBe('SELECT 23;');
});

test('current statement uses exact quoted body and selection/script remains explicit',async({page})=>{
 await open(page);
 const first="DO $body$ BEGIN PERFORM 'a;b'; END $body$;";
 await setSql(page,first+'\nSELECT 2;');
 await editorAction(page,'运行当前语句');
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(1);
 expect(await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==='database_execute_query').args.request.sql)).toBe(first);
 await expect(page.getByRole('status')).toContainText('完成');
 const editor=page.locator('.database-sql-editor .monaco-editor');await editor.click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.press('Home');await page.keyboard.press('Shift+End');
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(2);
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').at(-1).args.request.sql)).toBe('SELECT 2;');
 await expect(page.getByRole('status')).toContainText('完成');
 await setSql(page,'CREATE FUNCTION f() RETURNS int LANGUAGE SQL BEGIN ATOMIC SELECT 1; END;');
 await editorAction(page,'运行当前语句');await expect(page.locator('.database-error[role=alert]')).toContainText('无法可靠确定当前语句');
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(2);
});
test('local formatting preserves comments, undo and malformed drafts without external requests',async({page})=>{
 await open(page);const external=[];const origin=new URL(page.url()).origin;page.on('request',r=>{if(new URL(r.url()).origin!==origin&&!r.url().startsWith('data:'))external.push(r.url());});
 const original="-- keep ; comment\nselect a,b from synthetic where id=1; /* keep trailing */";
 await setSql(page,original);await page.evaluate(()=>window.databaseFixture.setCursor(2,1));await page.keyboard.press('F1');const commands=page.locator('.quick-input-widget .quick-input-filter input');await commands.fill('>格式化');await page.keyboard.press('Enter');
 await expect.poll(()=>modelValue(page)).not.toBe(original);
 const formatted=await modelValue(page);expect(formatted).toContain('-- keep ; comment');expect(formatted).toContain('/* keep trailing */');expect(formatted).toContain('\n');
 await page.locator('.database-sql-editor .monaco-editor').click();await page.keyboard.press('ControlOrMeta+Z');await expect.poll(()=>modelValue(page)).toBe(original);
 const malformed="select 'unterminated";await setSql(page,malformed);await editorAction(page,'格式化');await expect(page.locator('.database-error[role=alert]')).toContainText('原内容已保留');expect(await modelValue(page)).toBe(malformed);expect(external).toEqual([]);
});
test('session models and drafts stay isolated across navigation and Monaco find remains local',async({page})=>{
 await open(page);await setSql(page,'SELECT original_draft;');
 await page.getByRole('button',{name:'未连接 Synthetic 1',exact:true}).click();await page.getByRole('button',{name:'查询控制台',exact:true}).click();await page.getByRole('dialog',{name:'查询控制台'}).getByRole('button',{name:'新建 Console',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 1'});await dialog.getByLabel('本次密码').fill('synthetic-only');await dialog.getByRole('button',{name:'连接',exact:true}).click();
 const second=page.getByRole('region',{name:'SQL · Synthetic 1',exact:true});const editor=second.locator('.monaco-editor');await expect(editor).toBeVisible();await editor.click();await page.keyboard.insertText('SELECT independent_draft;');
 await page.keyboard.press('ControlOrMeta+f');await expect(second.locator('.find-widget')).toBeVisible();await page.keyboard.press('Escape');
 await page.getByRole('tablist',{name:'数据库操作标签'}).getByRole('tab',{name:/Console · Synthetic 0/}).click();await expect(page.getByRole('region',{name:'SQL · Synthetic 0',exact:true})).toContainText('original_draft');
 await page.getByRole('tablist',{name:'数据库操作标签'}).getByRole('tab',{name:/Console · Synthetic 1/}).click();await expect(second).toContainText('independent_draft');await expect(second).not.toContainText('original_draft');
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(0);
 expect(await page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');return (await loadMonaco()).editor.getModels().filter(m=>m.uri.authority==='dssh-database').length;})).toBe(2);
});
test('a delayed format result cannot overwrite a changed draft',async({page})=>{
 await open(page);let release;const held=new Promise(resolve=>release=resolve);let requested;const started=new Promise(resolve=>requested=resolve);
 await page.route('**/src/database/sqlFormat.worker.ts*',async route=>{const response=await route.fetch();requested();await held;await route.fulfill({response});});
 await setSql(page,'select a,b from synthetic');await editorAction(page,'格式化');await started;
 await setSql(page,'SELECT newer_draft;');release();
 await expect(page.locator('.database-error[role=alert]')).toContainText('未覆盖新内容');expect(await modelValue(page)).toBe('SELECT newer_draft;');
});
