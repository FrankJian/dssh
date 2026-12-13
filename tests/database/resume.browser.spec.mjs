import {test,expect} from '@playwright/test';

async function connect(page){
 await page.goto('/tests/database/index.html?savedPassword=1&unified=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT resume_safe_draft;'));
}

test('resume refetch marks an invalidated connection without losing the SQL draft',async({page})=>{
 await connect(page);
 await page.evaluate(()=>{window.databaseFixture.invalidateSessions();window.dispatchEvent(new Event('focus'));});
 await expect(page.getByText(/连接已失效，事务、临时表和执行结果可能未知/)).toBeVisible();
 await expect(page.getByRole('button',{name:'运行选区 / 脚本',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'运行当前语句',exact:true})).toHaveCount(0);
 expect(await page.evaluate(async()=>{const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');const monaco=await loadMonaco();return monaco.editor.getModels().find(model=>model.uri.authority==='dssh-database')?.getValue();})).toBe('SELECT resume_safe_draft;');
 const executed=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query').length);
 expect(executed).toBe(0);
});

test('resume after sleep while running shows an unknown terminal state and never replays',async({page})=>{
 await page.goto('/tests/database/index.html?savedPassword=1&unified=1&hold=1');
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT keep_unknown;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect(page.getByRole('tab',{name:/查询正在运行/})).toBeVisible();
 await page.evaluate(()=>{window.databaseFixture.invalidateSessions();window.dispatchEvent(new Event('focus'));});
 await expect(page.getByText(/连接已失效，事务、临时表和执行结果可能未知/)).toBeVisible();
 await expect(page.getByRole('button',{name:'运行选区 / 脚本',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query').length)).toBe(1);
});
