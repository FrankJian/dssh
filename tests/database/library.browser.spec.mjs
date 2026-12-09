import {tmpdir} from "node:os";
import {join} from "node:path";
import {test,expect} from "@playwright/test";

for(const theme of ["dark","light"])test(`${theme}: connection CRUD/test uses explicit inputs and keeps failures`,async({page})=>{
  await page.goto(`/tests/database/index.html?theme=${theme}&saveError=1`);
  await expect(page.getByText("Synthetic 0",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"新建连接",exact:true}).first().click();
  const dialog=page.getByRole("dialog",{name:"新建数据库连接"});
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox",{name:"名称",exact:true}).fill("Synthetic new");
  await dialog.getByRole("textbox",{name:"主机",exact:true}).fill("database.example.test");
  await dialog.getByRole("textbox",{name:"数据库",exact:true}).fill("fixture");
  await dialog.getByRole("textbox",{name:"用户名",exact:true}).fill("synthetic");
  await dialog.getByRole("button",{name:"测试连接",exact:true}).click();
  await expect(dialog.getByRole("status")).toContainText("连接成功");
  await dialog.getByRole("button",{name:"保存",exact:true}).click();
  await expect(dialog.getByRole("alert")).toContainText("合成保存失败");
  await expect(dialog.getByRole("textbox",{name:"名称",exact:true})).toHaveValue("Synthetic new");
  await page.keyboard.press("Escape");await expect(dialog).not.toBeVisible();
  const saved=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_save_profile").at(-1).args.request);
  expect(saved.password).toEqual({action:"keep"});expect(saved.id).toBeNull();
  expect(await page.evaluate(()=>Object.values(localStorage).join(""))).not.toContain("Synthetic new");
});

test("1000 connections render only a viewport and narrow layout retains space navigation",async({page})=>{
  await page.goto("/tests/database/index.html?many=1");
  await expect(page.getByText("Synthetic 0",{exact:true})).toBeVisible();
  expect(await page.locator(".database-profile-row").count()).toBeLessThan(30);
  await page.locator(".database-profile-list").evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await expect(page.getByText("Synthetic 999",{exact:true})).toBeVisible();
  await page.setViewportSize({width:560,height:720});
  await expect(page.getByRole("button",{name:"当前数据库空间",exact:true})).toBeVisible();
  expect((await page.getByRole("searchbox",{name:"搜索数据库连接"}).boundingBox()).width).toBeGreaterThanOrEqual(140);
  await page.getByRole("button",{name:"当前数据库空间",exact:true}).click();
  await page.getByRole("option",{name:"Synthetic project",exact:true}).click();
  await expect(page.getByText("Synthetic 0",{exact:true})).toBeVisible();
  await expect(page.getByText("Synthetic 999",{exact:true})).not.toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:join(tmpdir(),"dssh-database-narrow.png")});
});

test("copy never carries saved credentials and deletion requires a cancelable dialog",async({page})=>{
  await page.goto("/tests/database/index.html");
  await page.getByRole("button",{name:"复制",exact:true}).first().click();
  const editor=page.getByRole("dialog",{name:"复制数据库连接"});
  await expect(editor.getByRole("textbox",{name:"名称",exact:true})).toHaveValue("Synthetic 0 副本");
  await editor.getByRole("button",{name:"保存",exact:true}).click();
  await expect(editor).not.toBeVisible();
  const request=await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==="database_save_profile").args.request);
  expect(request.id).toBeNull();expect(request.password).toEqual({action:"keep"});
  await page.getByRole("button",{name:"删除",exact:true}).first().click();
  const confirm=page.getByRole("dialog",{name:"删除数据库连接"});
  await expect(confirm).toBeVisible();await confirm.getByRole("button",{name:"取消",exact:true}).click();
  expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==="database_delete_profile"))).toBe(false);
  await page.screenshot({path:join(tmpdir(),"dssh-database-wide.png")});
});
