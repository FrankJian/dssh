import {editorAction} from './editorActions.mjs';
import {test,expect} from "@playwright/test";
async function openQuery(page,extra=""){
 await page.goto(`/tests/database/index.html?${extra}`);
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 const dialog=page.getByRole("dialog",{name:"连接 · Synthetic 0"});
 await dialog.getByLabel("本次密码").fill("synthetic-only");
 await dialog.getByRole("button",{name:"连接",exact:true}).click();
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
}
test("view plan wraps exactly the current statement and never executes it directly",async({page})=>{
 await openQuery(page);
 await page.evaluate(()=>window.databaseFixture.setSql("SELECT 7;"));
 await page.getByRole("button",{name:"查看计划",exact:true}).click();
 await expect(page.getByRole("status").last()).toContainText("查看计划 · 完成");
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(1);
 const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").at(-1).args.request);
 expect(request.sql).toBe("EXPLAIN SELECT 7");
 expect(request).not.toHaveProperty('approvalId');
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
});
test("actual analysis submits the wrapped SQL only after explicit execution",async({page})=>{
 await openQuery(page);await page.evaluate(()=>window.databaseFixture.setSql("DELETE FROM orders WHERE id=1"));await editorAction(page,'执行分析');
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(1);
 expect(await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==='database_execute_query').args.request.sql)).toBe('EXPLAIN ANALYZE DELETE FROM orders WHERE id=1');
 await expect(page.getByRole('status').last()).toContainText('实际执行分析 · 完成');
});

test('ordinary execution clears the previous completed plan label',async({page})=>{
 await openQuery(page);await page.evaluate(()=>window.databaseFixture.setSql('SELECT 7;'));
 await page.getByRole('button',{name:'查看计划',exact:true}).click();
 await expect(page.getByRole('status').last()).toContainText('查看计划 · 完成');
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT 9;'));
 await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(2);
 const sql=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').at(-1).args.request.sql);
 expect(sql).toBe('SELECT 9;');
 await expect(page.getByRole('status').last()).toContainText('完成');
 await expect(page.getByRole('status').last()).not.toContainText('查看计划');
 await expect(page.getByRole('status').last()).not.toContainText('实际执行分析');
});

test("SQLite exposes the plain plan but disables actual analysis",async({page})=>{
 await page.goto("/tests/database/index.html?engine=sqlite");
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql("SELECT 8;"));
 await expect(page.getByRole('button',{name:'执行分析',exact:true})).toHaveCount(0);
 await page.getByRole("button",{name:"查看计划",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(1);
 const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").at(-1).args.request);
 expect(request.sql).toBe("EXPLAIN QUERY PLAN SELECT 8");
});
