import {test,expect} from "@playwright/test";
import {join} from "node:path";
import {tmpdir} from "node:os";
async function openSql(page,extra="") {
 await page.goto(`/tests/database/index.html?${extra}`);
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 const connect=page.getByRole("dialog",{name:"连接 · Synthetic 0"});
 await connect.getByRole("button",{name:"连接",exact:true}).click();
 const editor=page.locator(".database-sql-editor .monaco-editor");await expect(editor).toBeVisible();
 await editor.click({position:{x:120,y:12}});await page.keyboard.insertText("DELETE FROM synthetic_orders");
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();
 const approval=page.getByRole("dialog",{name:"确认生产操作"});await expect(approval).toBeVisible();return approval;
}
for(const theme of ["dark","light"])test(`${theme}: single production submission shows exact SQL and risks and requires name`,async({page})=>{
 const dialog=await openSql(page,`theme=${theme}`);
 await expect(dialog.getByRole("textbox",{name:"本次审批 SQL"})).toHaveValue("DELETE FROM synthetic_orders");
 await expect(dialog.getByLabel("生产操作风险")).toContainText("没有 WHERE");
 await expect(dialog.getByRole("button",{name:"确认并执行"})).toBeDisabled();
 await dialog.getByRole("textbox",{name:"确认连接名"}).fill("wrong");await expect(dialog.getByRole("button",{name:"确认并执行"})).toBeDisabled();
 await dialog.getByRole("textbox",{name:"确认连接名"}).fill("Synthetic 0");
 await expect(dialog.getByRole("button",{name:"确认并执行"})).toBeEnabled();
 await page.screenshot({path:join(tmpdir(),`dssh-production-${theme}.png`),animations:"disabled"});
 await dialog.getByRole("button",{name:"确认并执行"}).click();await expect(dialog).not.toBeVisible();await expect(page.locator(".database-query-status")).toContainText("完成");
 const calls=await page.evaluate(()=>window.databaseFixture.calls);
 const confirm=calls.find(call=>call.command==="database_confirm_approval").args.request;const execute=calls.find(call=>call.command==="database_execute_query").args.request;
 expect(confirm.scope).toEqual({kind:"once"});expect(confirm.connectionName).toBe("Synthetic 0");expect(execute.approvalId).toBe(confirm.approvalId);expect(execute.sql).toBe("DELETE FROM synthetic_orders");
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();await expect(page.getByRole("dialog",{name:"确认生产操作"})).toBeVisible();
 await page.keyboard.press("Escape");expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_execute_query").length)).toBe(1);
});
test("timed unlock keeps per-write confirmation, explicit relock revokes it",async({page})=>{
 const dialog=await openSql(page);
 await dialog.getByRole("button",{name:"生产授权范围"}).click();await page.getByRole("option",{name:"限时 15 分钟（每次仍需确认）",exact:true}).click();
 await dialog.getByRole("textbox",{name:"确认连接名"}).fill("Synthetic 0");await dialog.getByRole("button",{name:"确认并执行"}).click();
 await expect(page.getByRole("button",{name:"立即重锁",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();const again=page.getByRole("dialog",{name:"确认生产操作"});await expect(again).toBeVisible();
 await expect(again.getByRole("textbox",{name:"确认连接名"})).toHaveCount(0);await again.getByRole("button",{name:"取消",exact:true}).click();
 await page.getByRole("button",{name:"立即重锁",exact:true}).click();await expect(page.getByRole("button",{name:"立即重锁",exact:true})).not.toBeVisible();
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();await expect(page.getByRole("dialog",{name:"确认生产操作"}).getByRole("textbox",{name:"确认连接名"})).toBeVisible();
});
test("SQL changes discard an open approval and storage failure preserves the confirmation input",async({page})=>{
 const dialog=await openSql(page,"auditError=1");await dialog.getByRole("textbox",{name:"确认连接名"}).fill("Synthetic 0");await dialog.getByRole("button",{name:"确认并执行"}).click();
 await expect(dialog.getByRole("alert")).toContainText("未发送 SQL");await expect(dialog.getByRole("textbox",{name:"确认连接名"})).toHaveValue("Synthetic 0");
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==="database_execute_query"))).toBe(false);
 await page.evaluate(()=>window.databaseFixture.setSql("DROP TABLE changed_target"));await expect(dialog).not.toBeVisible();
 await expect(page.locator(".database-query-pane [role=alert]")).toContainText("SQL 已变化");
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==="database_discard_approval"))).toBe(true);
});
test("expired approval cannot be confirmed and narrow layout keeps cancel available",async({page})=>{
 await page.setViewportSize({width:560,height:720});const dialog=await openSql(page,"approvalExpired=1");
 await expect(dialog.getByRole("status")).toContainText("已过期");await dialog.getByRole("textbox",{name:"确认连接名"}).fill("Synthetic 0");await expect(dialog.getByRole("button",{name:"确认并执行"})).toBeDisabled();
 await dialog.getByRole("button",{name:"取消",exact:true}).click();await expect(dialog).not.toBeVisible();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==="database_execute_query"))).toBe(false);
});

test("transaction close offers rollback or cancel and never claims an unknown rollback succeeded",async({page})=>{
 await openSql(page,"transaction=1&rollbackUnknown=1");await page.keyboard.press("Escape");
 await page.getByRole("button",{name:"连接管理",exact:true}).click();await page.getByRole("button",{name:"断开",exact:true}).click();
 let dialog=page.getByRole("dialog",{name:"回滚并关闭数据库会话"});await expect(dialog).toBeVisible();await dialog.getByRole("button",{name:"取消",exact:true}).click();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_rollback_and_close"))).toBe(false);
 await page.getByRole("button",{name:"断开",exact:true}).click();dialog=page.getByRole("dialog",{name:"回滚并关闭数据库会话"});await dialog.getByRole("button",{name:"回滚并关闭",exact:true}).click();
 await expect(page.getByRole("status")).toContainText("回滚结果未知");expect(await page.getByRole("button",{name:"重试清理"}).count()).toBe(0);
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_close_session"))).toBe(false);
});
