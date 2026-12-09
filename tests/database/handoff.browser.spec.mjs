import {test,expect} from '@playwright/test';

async function connect(page){
 await page.goto('/tests/database/index.html?savedPassword=1&unified=1&hold=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT keep_detach_draft;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect(page.locator('.database-sql-editor')).toHaveCount(1);
}

test('a failed transfer restores the source tab without losing its draft',async({page})=>{
 await connect(page);
 await page.evaluate(()=>window.databaseWindowFixture.detach('database:session-0'));
 await page.evaluate(()=>window.databaseWindowFixture.abortDetach('database:session-0'));
 const readOnly=await page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');const monaco=await loadMonaco();return monaco.editor.getEditors().map(editor=>editor.getOption(monaco.editor.EditorOption.readOnly));});
 expect(readOnly).toEqual([false]);
 await expect(page.getByRole('tab',{name:/Synthetic 0/})).toBeVisible();
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_close_session'))).toHaveLength(0);
});

test('a committed transfer stops the source pane from consuming later results',async({page})=>{
 await connect(page);
 await page.evaluate(()=>window.databaseWindowFixture.detach('database:session-0'));
 await expect.poll(async()=>page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');const monaco=await loadMonaco();return monaco.editor.getEditors().map(editor=>editor.getOption(monaco.editor.EditorOption.readOnly));})).toEqual([true]);
 await page.evaluate(()=>window.databaseWindowFixture.forget('database:session-0'));
 await expect(page.getByRole('tab',{name:/Synthetic 0/})).toHaveCount(0);
 await page.evaluate(()=>window.databaseFixture.emitOld());
 await expect(page.getByText('STALE MUST NOT SHOW')).toHaveCount(0);
 await expect(page.locator('.database-sql-editor')).toHaveCount(0);
});
