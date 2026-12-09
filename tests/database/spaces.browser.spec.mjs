import {test,expect} from "@playwright/test";
test("narrow space management creates an ordered space and preserves references after refresh",async({page})=>{
 await page.setViewportSize({width:560,height:720});await page.goto("/tests/database/index.html");
 await page.getByRole("button",{name:"新建数据库空间",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"新建数据库空间"});await expect(dialog).toBeVisible();
 await dialog.getByRole("textbox",{name:"名称",exact:true}).fill("First project");
 await dialog.getByRole("button",{name:"空间位置",exact:true}).click();await page.getByRole("option",{name:"最前",exact:true}).click();
 await dialog.getByRole("checkbox",{name:"Synthetic 0",exact:true}).check();await dialog.getByRole("button",{name:"保存",exact:true}).click();
 await expect(dialog).not.toBeVisible();await expect(page.getByText("Synthetic 1",{exact:true})).not.toBeVisible();
 await expect(page.getByRole("button",{name:"编辑空间",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"刷新",exact:true}).click();await page.setViewportSize({width:1280,height:800});
 const names=await page.locator(".database-spaces > button").allTextContents();expect(names.indexOf("First project")).toBeLessThan(names.indexOf("Synthetic project"));
 const saved=await page.evaluate(()=>window.databaseFixture.calls.find(call=>call.command==="database_save_space").args);
 expect(saved.position).toBe(0);expect(saved.space.profileIds).toEqual(["profile-0"]);
 await page.getByRole("button",{name:"编辑空间",exact:true}).click();await expect(page.getByRole("dialog",{name:"编辑数据库空间"}).getByRole("textbox",{name:"名称",exact:true})).toHaveValue("First project");
});
test("space save failure is visible in the dialog and keeps unsaved input and old ordering",async({page})=>{
 await page.goto("/tests/database/index.html?spaceSaveError=1");await page.getByRole("button",{name:"Synthetic project",exact:true}).click();
 await page.getByRole("button",{name:"编辑空间",exact:true}).click();const dialog=page.getByRole("dialog",{name:"编辑数据库空间"});
 await dialog.getByRole("textbox",{name:"名称",exact:true}).fill("Unsaved project");await dialog.getByRole("button",{name:"保存",exact:true}).click();
 await expect(dialog.getByRole("alert")).toContainText("合成空间保存失败");await expect(dialog.getByRole("textbox",{name:"名称",exact:true})).toHaveValue("Unsaved project");
 await page.keyboard.press("Escape");await expect(page.getByRole("button",{name:"Synthetic project",exact:true})).toBeVisible();await expect(page.getByRole("button",{name:"Unsaved project",exact:true})).toHaveCount(0);
});

test("space deletion is confirmed, keeps the database connection, and does not disturb a running SQL draft",async({page})=>{
 await page.goto("/tests/database/index.html?savedPassword=1&hold=1");await page.getByRole("button",{name:"Synthetic project",exact:true}).click();
 await page.getByRole("button",{name:"连接",exact:true}).first().click();await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql("SELECT keep_space_draft;"));await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();
 await expect(page.getByRole("button",{name:"取消",exact:true})).toBeEnabled();
 await page.getByRole("button",{name:"连接管理",exact:true}).first().click();await page.getByRole("button",{name:"Synthetic project",exact:true}).click();
 const calls=()=>page.evaluate(()=>window.databaseFixture.calls);
 await page.getByRole("button",{name:"删除空间",exact:true}).click();const dialog=page.getByRole("dialog",{name:"删除数据库空间"});
 await expect(dialog).toContainText("数据库连接、凭据及已打开 SQL 会话保留");await expect(dialog).toContainText("未保存的 SQL 草稿仍保留");await expect(dialog).toContainText("不取消任务");
 await dialog.getByRole("button",{name:"取消",exact:true}).click();
 expect((await calls()).some(call=>call.command==="database_delete_space")).toBe(false);
 await expect(page.getByRole("button",{name:"Synthetic project",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"删除空间",exact:true}).click();await dialog.getByRole("button",{name:"删除",exact:true}).click();
 await expect(page.getByRole("button",{name:"Synthetic project",exact:true})).toHaveCount(0);
 const all=await calls();expect(all.filter(call=>call.command==="database_delete_space")).toHaveLength(1);
 expect(all.some(call=>call.command==="database_delete_profile")).toBe(false);
 expect(all.some(call=>call.command==="database_close_session")).toBe(false);
 expect(all.some(call=>call.command==="database_cancel_query")).toBe(false);
 await page.getByRole("button",{name:"SQL",exact:true}).click();await expect(page.locator(".database-sql-editor .monaco-editor")).toContainText("SELECT keep_space_draft;");
 await page.getByRole("button",{name:"取消",exact:true}).click();await expect(page.getByRole("button",{name:"取消",exact:true})).toBeDisabled();
});
