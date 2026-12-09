import {test,expect} from "@playwright/test";
import {tmpdir} from "node:os";
import {join} from "node:path";
async function openQuery(page,extra="") {
 await page.goto(`/tests/database/index.html?${extra}`);
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 const dialog=page.getByRole("dialog",{name:"连接 · Synthetic 0"});
 await dialog.getByLabel("本次密码").fill("synthetic-only");await dialog.getByRole("button",{name:"连接",exact:true}).click();
 const editor=page.locator(".database-sql-editor .monaco-editor");await expect(editor).toBeVisible();return editor;
}
test("SQL receives early channel events, preserves precision and virtualizes both axes",async({page})=>{
 const errors=[];page.on("pageerror",error=>errors.push(error.message));
 const editor=await openQuery(page);await editor.click({position:{x:120,y:12}});await page.keyboard.insertText("SELECT * FROM synthetic_wide");
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();
 await expect(page.getByRole("status")).toContainText("完成 · 10000 行");
 await expect(page.getByRole("gridcell",{name:"9007199254740993",exact:true})).toBeVisible();
 expect(await page.getByRole("gridcell").count()).toBeLessThan(1600);
 expect(await page.getByRole("columnheader").count()).toBeLessThan(20);
 const grid=page.getByRole("grid",{name:"查询结果"});
 await grid.evaluate(el=>{el.scrollTop=el.scrollHeight;el.scrollLeft=el.scrollWidth;});
 await expect(page.getByRole("gridcell",{name:"r9999:c99",exact:true})).toBeVisible();
 const header=await page.getByRole("columnheader").last().boundingBox();const cell=await page.getByRole("gridcell",{name:"r9999:c99",exact:true}).boundingBox();expect(Math.abs(header.x-cell.x)).toBeLessThan(1);
 await page.screenshot({path:join(tmpdir(),"dssh-database-query-wide.png")});
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_acknowledge_batch").length)).toBe(50);
 await page.setViewportSize({width:560,height:720});await page.waitForTimeout(100);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:join(tmpdir(),"dssh-database-query-narrow.png")});
 expect(errors).toEqual([]);
});
test("production rejection retains SQL and cancellation uses the exact subscription",async({page})=>{
 const editor=await openQuery(page,"hold=1&theme=light&approvalReject=1");await editor.click({position:{x:120,y:12}});await page.keyboard.insertText("DELETE FROM synthetic");
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();
 await expect(page.locator(".database-query-pane [role=alert]")).toContainText("生产连接已锁定");
 await editor.click({position:{x:120,y:12}});await page.keyboard.press("ControlOrMeta+A");await page.keyboard.insertText("SELECT pg_sleep(30)");
 await page.keyboard.press("ControlOrMeta+Enter");
 await expect(page.getByRole("button",{name:"取消",exact:true})).toBeEnabled();
 await page.getByRole("button",{name:"取消",exact:true}).click();await expect(page.getByRole("status")).toContainText("已取消");
 const request=await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==="database_cancel_query").args.query);
 expect(request.queryId).toMatch(/^query-/);expect(request.subscriptionGeneration).toBeTruthy();expect(request).not.toHaveProperty("ownerWindow");
 await page.getByRole("button",{name:"连接管理",exact:true}).click();await page.getByRole("button",{name:"断开",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"关闭 SQL 会话"});await expect(dialog).toBeVisible();await dialog.getByRole("button",{name:"取消",exact:true}).click();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==="database_close_session"))).toBe(false);
});
