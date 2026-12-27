import {test,expect} from "@playwright/test";

async function connect(page){
  await page.goto("/tests/database/index.html?savedPassword=1");
  await page.getByRole("button",{name:"连接",exact:true}).first().click();
  await expect(page.locator(".database-sql-editor .monaco-editor")).toBeVisible();
}

async function modelValue(page){
  return page.evaluate(async()=>{
    const {loadMonaco}=await import("/src/sftp/monacoLoader.ts");
    const monaco=await loadMonaco();
    return monaco.editor.getModels().find(model=>model.uri.authority==="dssh-database")?.getValue();
  });
}

test("SQL completion uses catalog pages and never changes submitted text",async({page})=>{
  await connect(page);
  await page.evaluate(()=>window.databaseFixture.setSql("SELECT * FROM "));
  await page.evaluate(()=>window.databaseFixture.setCursor(1,15));
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  const suggest=page.locator(".suggest-widget.visible");
  await expect(suggest).toBeVisible();
  await expect(suggest).toContainText("orders");
  const before=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_catalog").length);
  await page.keyboard.press("Escape");
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  await expect(suggest).toBeVisible();
  // Repeating the same context uses the bounded completion cache instead of a
  // second catalog request burst.
  expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_catalog").length)).toBe(before);
  await page.keyboard.press("Escape");
  expect(await modelValue(page)).toBe("SELECT * FROM ");
  expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==="database_execute_query").length)).toBe(0);
});

test("completion is silent inside strings and comments",async({page})=>{
  await connect(page);
  await page.evaluate(()=>window.databaseFixture.setSql("SELECT '"));
  await page.evaluate(()=>window.databaseFixture.setCursor(1,9));
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  await expect(page.locator(".suggest-widget.visible")).toHaveCount(0);
  await page.evaluate(()=>window.databaseFixture.setSql("SELECT /* open"));
  await page.evaluate(()=>window.databaseFixture.setCursor(1,14));
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  await expect(page.locator(".suggest-widget.visible")).toHaveCount(0);
  expect(await modelValue(page)).toBe("SELECT /* open");
});

test("suggestions show a connection/schema source for same-named tables",async({page})=>{
  await connect(page);
  await page.evaluate(()=>window.databaseFixture.setSql("SELECT * FROM "));
  await page.evaluate(()=>window.databaseFixture.setCursor(1,15));
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  const suggest=page.locator(".suggest-widget.visible");
  await expect(suggest).toBeVisible();
  await expect(suggest).toContainText("public");
});


test("typing opens keyword, table and alias-column suggestions",async({page})=>{
  await connect(page);
  await page.evaluate(()=>window.databaseFixture.setCursor(1,1));
  await page.keyboard.type("sel",{delay:100});
  const suggest=page.locator(".suggest-widget.visible");
  await expect(suggest).toContainText("SELECT");
  await page.keyboard.press("Tab");
  await expect.poll(()=>modelValue(page)).toBe("SELECT ");
  await page.keyboard.type("* FROM orders",{delay:100});
  await expect(suggest).toContainText("orders");
  await page.keyboard.press("Tab");
  await expect.poll(()=>modelValue(page)).toBe("SELECT * FROM orders ");
  await page.keyboard.type("o WHERE o.",{delay:100});
  await expect(suggest).toContainText("id");
  await expect(suggest).toContainText("name");
  await page.keyboard.press("Tab");
  await expect.poll(()=>modelValue(page)).toMatch(/SELECT \* FROM orders o WHERE o\.(id|name) $/);
  expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==="database_execute_query"))).toBe(false);
});


test("accepting a completion reuses the following space and places the cursor after it",async({page})=>{
  await connect(page);
  await page.evaluate(()=>window.databaseFixture.setSql("sel FROM orders"));
  await page.evaluate(()=>window.databaseFixture.setCursor(1,4));
  await page.evaluate(()=>window.databaseFixture.triggerSuggest());
  await expect(page.locator(".suggest-widget.visible")).toContainText("SELECT");
  await page.keyboard.press("Enter");
  await expect.poll(()=>modelValue(page)).toBe("SELECT FROM orders");
  const position=await page.evaluate(async()=>{
    const {loadMonaco}=await import("/src/sftp/monacoLoader.ts");
    return (await loadMonaco()).editor.getEditors().find(editor=>editor.getModel()?.uri.authority==="dssh-database").getPosition();
  });
  expect(position).toEqual({lineNumber:1,column:8});
});

test('MySQL se offers multiword statements, word matches and select templates',async({page})=>{
 await page.goto('/tests/database/index.html?savedPassword=1&engine=mysql');
 await page.getByRole('button',{name:'查询控制台',exact:true}).click();
 await page.getByRole('dialog',{name:'查询控制台'}).getByRole('button',{name:'新建 Console',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
 await page.evaluate(()=>window.databaseFixture.setSql('se'));await page.evaluate(()=>window.databaseFixture.setCursor(1,3));await page.evaluate(()=>window.databaseFixture.triggerSuggest());
 const suggest=page.locator('.suggest-widget.visible');await expect(suggest).toBeVisible();
 for(const label of ['SELECT','SET ROLE','SET DEFAULT ROLE','SET PASSWORD'])await expect(suggest).toContainText(label);
 await page.keyboard.press('Escape');
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query').length)).toBe(0);
});
