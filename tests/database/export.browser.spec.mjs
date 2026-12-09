import {test,expect} from "@playwright/test";
import {tmpdir} from "node:os";
import {join} from "node:path";

async function openResult(page,extra=""){
 await page.goto(`/tests/database/index.html?${extra}`);
 await page.getByRole("button",{name:"连接",exact:true}).first().click();
 const dialog=page.getByRole("dialog",{name:"连接 · Synthetic 0"});
 await dialog.getByLabel("本次密码").fill("synthetic-only");
 await dialog.getByRole("button",{name:"连接",exact:true}).click();
 await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql("SELECT * FROM synthetic"));
 await page.getByRole("button",{name:"运行选区 / 脚本",exact:true}).click();
 await expect(page.getByRole("status")).toContainText("完成");
 await page.getByRole("button",{name:"导出已加载范围",exact:true}).click();
}

for(const theme of ["dark","light"]){
 test(`${theme}: loaded-range export streams bounded chunks and shows source/range warnings`,async({page})=>{
  await openResult(page,`theme=${theme}&truncation=valueLimit`);
  const dialog=page.getByRole("dialog",{name:"导出结果"});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("当前已加载结果");
  await expect(dialog).toContainText("10,000 行");
 await expect(dialog).toContainText("预览");
  await dialog.getByRole("button",{name:"选择位置并导出",exact:true}).click();
 await expect(dialog.getByText("导出完成，目标文件已原子替换。")).toBeVisible();
  const files=await page.evaluate(()=>Object.fromEntries(window.databaseFixture.exportFiles));
  const csv=files["/synthetic/export.csv"];
  expect(csv.startsWith("column_0,")).toBe(true);
  expect(csv.split("\r\n")[1]).toContain("9007199254740993");
  expect(csv.split("\r\n")[1]).toContain("… [预览]");
  expect(csv.split("\r\n").length).toBeGreaterThan(9000);
  const chunks=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==="database_export_append"));
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.every(call=>String(call.args.data).length<=4*1024*1024)).toBe(true);
  await page.screenshot({path:join(tmpdir(),`dssh-database-export-${theme}.png`),animations:"disabled"});
 });
}

test("failed writes keep the old file",async({page})=>{
 await openResult(page,"exportFail=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByRole("button",{name:"选择位置并导出",exact:true}).click();
 await expect(dialog.getByRole("alert")).toContainText("合成磁盘写入失败");
 const calls=await page.evaluate(()=>window.databaseFixture.calls.map(call=>call.command));
 expect(calls.filter(command=>command==="database_export_append").length).toBeGreaterThan(0);
 expect(calls).not.toContain("database_export_commit");
 await dialog.getByRole("button",{name:"关闭",exact:true}).last().click();
 await expect(dialog).not.toBeVisible();
});

test("cancelled native save dialog never opens an export task",async({page})=>{
 await openResult(page,"exportCancel=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByRole("button",{name:"选择位置并导出",exact:true}).click();
 await expect(dialog.getByRole("button",{name:"选择位置并导出",exact:true})).toBeEnabled();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_export_begin"))).toBe(false);
});

test("existing target requires an explicit overwrite confirmation",async({page})=>{
 await openResult(page,"exportExists=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByRole("button",{name:"选择位置并导出",exact:true}).click();
 await expect(dialog.getByRole("alert")).toContainText("目标文件已存在");
 await dialog.getByRole("button",{name:"覆盖并导出",exact:true}).click();
 await expect(dialog.getByText("导出完成，目标文件已原子替换。")).toBeVisible();
 const begins=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_export_begin").map(call=>call.args));
 expect(begins.map(begin=>begin.overwrite)).toEqual([false,true]);
});

test("cancelling a slow export stops writing and never commits the target",async({page})=>{
 await openResult(page,"exportSlow=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByRole("button",{name:"选择位置并导出",exact:true}).click();
 await expect(dialog.getByText(/正在写入/)).toBeVisible();
 await dialog.getByRole("button",{name:"取消导出",exact:true}).click();
 await expect(dialog.getByText("导出已取消，原目标文件未被替换。")).toBeVisible();
 const calls=await page.evaluate(()=>window.databaseFixture.calls.map(call=>call.command));
 expect(calls).not.toContain("database_export_commit");
 expect(calls.filter(command=>command==="database_export_append").length).toBeLessThan(50);
});

test("full export re-runs the submitted SQL with an explicit warning and writes the complete stream",async({page})=>{
 await openResult(page,"");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByLabel("导出范围").click();
 await page.getByRole("option",{name:"重新执行并导出完整结果",exact:true}).click();
 await expect(dialog).toContainText("结果可能与当前预览不同");
 await dialog.getByRole("button",{name:"选择位置并重新执行导出",exact:true}).click();
 await expect(dialog.getByText("导出完成，目标文件已原子替换。")).toBeVisible();
 const call=await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==="database_export_start_full"));
 expect(call.args.request.sql).toBe("SELECT * FROM synthetic");
 expect(call.args.request.format).toBe("csv");
 const files=await page.evaluate(()=>Object.fromEntries(window.databaseFixture.exportFiles));
 expect(files["/synthetic/export.csv"]).toContain("1,alpha");
});

test("full export polls only bounded status and cancellation reaches the backend",async({page})=>{
 await openResult(page,"fullExportSlow=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByLabel("导出范围").click();
 await page.getByRole("option",{name:"重新执行并导出完整结果",exact:true}).click();
 await dialog.getByRole("button",{name:"选择位置并重新执行导出",exact:true}).click();
 await expect(dialog.getByRole("button",{name:"取消导出",exact:true})).toBeVisible();
 await dialog.getByRole("button",{name:"取消导出",exact:true}).click();
 await expect(dialog).toContainText("导出已取消");
 const calls=await page.evaluate(()=>window.databaseFixture.calls.map(call=>call.command));
 expect(calls.filter(command=>command==="database_export_status").length).toBeGreaterThan(0);
 expect(calls.filter(command=>command==="database_export_append").length).toBe(0);
 expect(calls).toContain("database_export_cancel_full");
 const files=await page.evaluate(()=>Object.fromEntries(window.databaseFixture.exportFiles));
 expect(files["/synthetic/export.csv"]).toBeUndefined();
});

test("full export refuses write SQL and keeps the destination untouched",async({page})=>{
 await openResult(page,"fullExportWrite=1");
 const dialog=page.getByRole("dialog",{name:"导出结果"});
 await dialog.getByLabel("导出范围").click();
 await page.getByRole("option",{name:"重新执行并导出完整结果",exact:true}).click();
 await dialog.getByRole("button",{name:"选择位置并重新执行导出",exact:true}).click();
 await expect(dialog.getByRole("alert")).toContainText("只接受单条明确的只读查询");
 const files=await page.evaluate(()=>Object.fromEntries(window.databaseFixture.exportFiles));
 expect(files["/synthetic/export.csv"]).toBeUndefined();
});
