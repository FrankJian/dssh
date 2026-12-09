import {test,expect} from "@playwright/test";

async function openQuery(page,extra=""){
 await page.goto(`/tests/database/index.html?${extra}`);
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 const dialog=page.getByRole("dialog",{name:"连接 · Synthetic 0"});
 await dialog.getByLabel("本次密码").fill("synthetic-only");
 await dialog.getByRole("button",{name:"连接",exact:true}).click();
 const editor=page.locator(".database-sql-editor .monaco-editor");
 await expect(editor).toBeVisible();
 return editor;
}
const executeCount=page=>page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_execute_query").length);

test("database shortcuts stay scoped to the active SQL pane",async({page})=>{
 const editor=await openQuery(page);
 await editor.click({position:{x:120,y:12}});
 await page.keyboard.insertText("SELECT 1;");
 // The run binding submits only from the SQL pane.
 await page.keyboard.press("ControlOrMeta+Enter");
 await expect.poll(()=>executeCount(page)).toBe(1);
 // A terminal-like input and the page body must not dispatch database actions.
 const outside=page.locator("body");
 await outside.click({position:{x:2,y:2}});
 const before=await executeCount(page);
 await page.keyboard.press("ControlOrMeta+Enter");
 await page.keyboard.press("ControlOrMeta+Shift+R");
 await page.waitForTimeout(50);
 expect(await executeCount(page)).toBe(before);
 // IME composition and open modal dialogs never run SQL.
 await editor.click({position:{x:120,y:12}});
 await page.evaluate(()=>{
  const target=document.querySelector(".database-sql-editor .monaco-editor");
  target?.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",ctrlKey:true,metaKey:true,isComposing:true,bubbles:true}));
 });
 await page.waitForTimeout(50);
 expect(await executeCount(page)).toBe(before);
 await page.keyboard.press("ControlOrMeta+Shift+K");
 const library=page.getByRole("dialog",{name:/查询库|收藏/});
 await expect(library).toBeVisible();
 await page.keyboard.press("ControlOrMeta+Enter");
 await page.waitForTimeout(50);
 expect(await executeCount(page)).toBe(before);
 await library.getByRole("button",{name:"关闭",exact:true}).click();
 // Save/export shortcuts are local UI actions and do not submit SQL.
 await editor.click({position:{x:120,y:12}});
 await page.keyboard.press("ControlOrMeta+Shift+U");
 await expect(page.getByRole("dialog",{name:"导出结果"})).toBeVisible();
 await page.getByRole("dialog",{name:"导出结果"}).locator("[data-export-cancel]").click();
 expect(await executeCount(page)).toBe(before);
});

test("cancel shortcut uses the live query and explanation keeps the same protection",async({page})=>{
 const editor=await openQuery(page,"hold=1");
 await editor.click({position:{x:120,y:12}});
 await page.keyboard.insertText("SELECT pg_sleep(30)");
 await page.keyboard.press("ControlOrMeta+Enter");
 await expect(page.getByRole("button",{name:"取消",exact:true})).toBeEnabled();
 await page.keyboard.press("ControlOrMeta+Escape");
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_cancel_query").length)).toBe(1);
 await expect(page.getByRole("status")).toContainText("已取消");
 // Explain goes through the normal approval/execute path.
 await editor.click({position:{x:120,y:12}});
 await page.keyboard.press("ControlOrMeta+A");
 await page.keyboard.insertText("SELECT 7;");
 const before=await executeCount(page);
 await page.keyboard.press("ControlOrMeta+Alt+P");
 await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_prepare_approval"&&String(call.args.request.sql).startsWith("EXPLAIN")))).toBe(true);
 // The plan submission is asynchronous: with no approval required it will
 // execute EXPLAIN through the normal path, so wait for the count to settle
 // instead of sampling before the pending invoke resolves.
 await expect.poll(()=>executeCount(page)).toBeGreaterThan(before);
 const settled=await executeCount(page);
 await page.waitForTimeout(50);
 expect(await executeCount(page)).toBe(settled);
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_execute_query"&&String(call.args.request.sql).startsWith("EXPLAIN")))).toBe(true);
});
