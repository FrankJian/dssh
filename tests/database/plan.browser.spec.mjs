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
 await expect(page.getByRole("status").last()).toContainText("查看计划");
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(1);
 const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").at(-1).args.request);
 expect(request.sql).toBe("EXPLAIN SELECT 7");
 expect(request.approvalId).toBeNull();
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
});
test("actual analysis of a production write requires the same approval as the write",async({page})=>{
 await openQuery(page);
 await page.evaluate(()=>window.databaseFixture.setSql("DELETE FROM orders WHERE id=1"));
 await page.getByRole("button",{name:"执行分析",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"确认生产操作"});
 await expect(dialog).toBeVisible();
 await expect(dialog).toContainText("EXPLAIN ANALYZE DELETE FROM orders WHERE id=1");
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(0);
 await dialog.getByRole("button",{name:"取消",exact:true}).click();
 await expect(dialog).not.toBeVisible();
});
test("SQLite exposes the plain plan but disables actual analysis",async({page})=>{
 await page.goto("/tests/database/index.html?engine=sqlite");
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql("SELECT 8;"));
 await expect(page.getByRole("button",{name:"执行分析",exact:true})).toBeDisabled();
 await page.getByRole("button",{name:"查看计划",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(1);
 const request=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").at(-1).args.request);
 expect(request.sql).toBe("EXPLAIN QUERY PLAN SELECT 8");
});
