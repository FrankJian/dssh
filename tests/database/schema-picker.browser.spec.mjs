import {test,expect} from '@playwright/test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

for(const [engine,theme,initial,selected,sql] of [
  ['mysql','light','fixture','sys','USE `sys`;'],
  ['postgres','dark','public','sales','SET search_path TO "sales";'],
])test(`Console scope selection preserves drafts and current scope (${engine})`,async({page})=>{
  await page.setViewportSize({width:theme==='dark'?720:1280,height:800});
  await page.goto(`/tests/database/index.html?savedPassword=1&engine=${engine}&theme=${theme}${engine==='mysql'?'&mysqlSchemas=1':''}`);
  await page.getByRole('button',{name:'连接',exact:true}).first().click();
  await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();
  await page.evaluate(()=>window.databaseFixture.setSql('SELECT keep_this_draft;'));
  const picker=page.getByRole('button',{name:'当前数据库 / 架构',exact:true});
  await expect(picker).toContainText(initial);
  await picker.click();
  await page.getByRole('option',{name:selected,exact:true}).click();
  await expect(picker).toContainText(selected);
  expect(await page.evaluate(async()=>{
    const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');
    return (await loadMonaco()).editor.getModels().find(model=>model.uri.authority==='dssh-database').getValue();
  })).toBe('SELECT keep_this_draft;');
  const submitted=await page.evaluate(()=>window.databaseFixture.calls.find(call=>call.command==='database_execute_query').args.request);
  expect(submitted.sql).toBe(sql);
  expect(submitted).not.toHaveProperty('approvalId');
  await picker.click();
  await expect(page.getByRole('listbox',{name:'当前数据库 / 架构'})).toBeInViewport();
  await page.screenshot({path:join(tmpdir(),`dssh-console-schema-${theme}.png`),animations:"disabled"});
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
});


test('directory retry and failed switch keep the original scope',async({page})=>{
  await page.goto('/tests/database/index.html?savedPassword=1&engine=mysql&mysqlSchemas=1&schemaDirectoryError=1&schemaSwitchFail=1');
  await page.getByRole('button',{name:'连接',exact:true}).first().click();
  const picker=page.getByRole('button',{name:'当前数据库 / 架构',exact:true});
  await expect(picker).toBeEnabled();
  await picker.click();
  await page.getByRole('option',{name:'读取失败，点击重试',exact:true}).click();
  await picker.click();
  await page.getByRole('option',{name:'sys',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'合成目录切换失败。'})).toBeVisible();
  await expect(picker).toContainText('fixture');
});
