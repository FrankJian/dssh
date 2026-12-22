import {test,expect} from '@playwright/test';import {tmpdir} from 'node:os';import {join} from 'node:path';
async function engine(dialog,page,name){await dialog.getByRole('button',{name:'数据库类型',exact:true}).click();await page.getByRole('option',{name,exact:true}).click();}
async function openExisting(page,url){await page.goto(url);await page.getByRole('button',{name:'连接',exact:true}).first().click();const password=page.getByRole('dialog',{name:/连接 ·/});await password.getByLabel('本次密码').fill('synthetic');await password.getByRole('button',{name:'连接',exact:true}).click();await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();}
for(const theme of ['light','dark'])test(`${theme}: capability catalog compares all engines and stays inside a narrow dialog`,async({page})=>{
 await page.goto(`/tests/database/index.html?theme=${theme}`);await page.getByRole('button',{name:'引擎能力',exact:true}).click();const dialog=page.getByRole('dialog',{name:'数据库引擎能力'});
 for(const name of ['PostgreSQL','MySQL','MariaDB','SQLite'])await expect(dialog.getByRole('rowheader',{name,exact:true})).toBeVisible();
 await expect(dialog.getByRole('row',{name:/MySQL/})).toContainText('要求 8.0+');await expect(dialog.getByRole('row',{name:/MariaDB/})).toContainText('要求 10.6+');await expect(dialog.getByRole('row',{name:/SQLite/})).toContainText('不适用');
 await dialog.locator('summary').click();await expect(dialog).toContainText('非事务表');await page.setViewportSize({width:560,height:760});
 await page.screenshot({path:join(tmpdir(),`dssh-database-capabilities-${theme}.png`),animations:'disabled'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'引擎能力',exact:true})).toBeFocused();
});
for(const [name,id,version] of [['MySQL','mysql','8.4.synthetic'],['MariaDB','mariadb','11.4.synthetic']])test(`${name}: form tests, saves and opens the correct engine with live version metadata`,async({page})=>{
 await page.goto('/tests/database/index.html');await page.getByRole('button',{name:'新建连接',exact:true}).first().click();const form=page.getByRole('dialog',{name:'新建数据库连接'});
 await engine(form,page,name);await expect(form.getByLabel('端口',{exact:true})).toHaveValue('3306');await expect(form.getByLabel('Schema',{exact:true})).toHaveCount(0);
 await form.getByLabel('名称',{exact:true}).fill(`New ${name}`);await form.getByLabel('主机',{exact:true}).fill('database.synthetic.test');await form.getByLabel('用户名',{exact:true}).fill('synthetic');await form.getByLabel('数据库',{exact:true}).fill('synthetic');
 await form.getByRole('button',{name:'测试连接',exact:true}).click();await expect(form.getByRole('status')).toContainText('未加密');await form.getByRole('button',{name:'保存',exact:true}).click();
 const request=await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==='database_save_profile').args.request);expect(request.config.target.tls).toEqual({mode:'disabled',caFile:null});
 const tested=await page.evaluate(()=>window.databaseFixture.calls.find(c=>c.command==='database_test_connection').args.request);
 expect(tested.config.target.tls).toEqual(request.config.target.tls);
 expect(request.config.engine).toBe(id);expect(request.config.target.schema).toBe(null);
 await page.getByRole('button',{name:'搜索连接或对象',exact:true}).click();await page.getByRole('searchbox',{name:'搜索连接或对象',exact:true}).fill(`New ${name}`);await page.getByRole('button',{name:'连接',exact:true}).click();const password=page.getByRole('dialog',{name:`连接 · New ${name}`});await password.getByLabel('本次密码').fill('synthetic');await password.getByRole('button',{name:'连接',exact:true}).click();
 await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();await page.getByRole('button',{name:'连接能力',exact:true}).click();const info=page.getByRole('dialog',{name:'当前连接能力'});await expect(info).toContainText(version);await expect(info.getByRole('rowheader',{name,exact:true})).toBeVisible();
});
test('per-engine drafts restore PostgreSQL schema and ports without carrying schema into MySQL',async({page})=>{
 await page.goto('/tests/database/index.html');await page.getByRole('button',{name:'新建连接',exact:true}).first().click();const form=page.getByRole('dialog',{name:'新建数据库连接'});await form.getByLabel('Schema',{exact:true}).fill('analytics');
 await engine(form,page,'MySQL');await form.getByLabel('端口',{exact:true}).fill('13306');await engine(form,page,'PostgreSQL');await expect(form.getByLabel('端口',{exact:true})).toHaveValue('5432');await expect(form.getByLabel('Schema',{exact:true})).toHaveValue('analytics');
 await engine(form,page,'SQLite');await form.getByLabel('SQLite 文件路径').fill('/synthetic/draft.sqlite');await engine(form,page,'MySQL');await expect(form.getByLabel('端口',{exact:true})).toHaveValue('13306');await expect(form.getByLabel('Schema',{exact:true})).toHaveCount(0);await engine(form,page,'SQLite');await expect(form.getByLabel('SQLite 文件路径')).toHaveValue('/synthetic/draft.sqlite');
});
test('missing cancellation permissions stay in the tooltip and capabilities dialog and capability errors never replace a SQL draft',async({page})=>{
 await openExisting(page,'/tests/database/index.html?engine=mysql&noCancel=1');const stop=page.getByRole('toolbar',{name:'Console 操作'}).getByRole('button',{name:'取消',exact:true});
 await expect(stop).toBeDisabled();
 await expect(stop).toHaveAttribute('title',/权限未确认/);
 await expect(page.getByText(/连接时未确认取消权限/)).toHaveCount(0);
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT 123;'));
 await page.getByRole('button',{name:'连接能力',exact:true}).click();let info=page.getByRole('dialog',{name:'当前连接能力'});await expect(info).toContainText('权限或身份未确认');await page.keyboard.press('Escape');
 await page.evaluate(()=>window.databaseFixture.setCapabilityFailure(true));await page.getByRole('button',{name:'连接能力',exact:true}).click();await info.getByRole('button',{name:'重新读取',exact:true}).click();await expect(info.getByRole('alert')).toContainText('合成连接能力读取失败');
 await page.evaluate(()=>window.databaseFixture.setCapabilityFailure(false));await info.getByRole('button',{name:'重新读取',exact:true}).click();await expect(info.getByRole('alert')).toHaveCount(0);await page.keyboard.press('Escape');
 expect(await page.evaluate(async()=>{const monaco=await import('/src/sftp/monacoLoader.ts');return (await monaco.loadMonaco()).editor.getModels().find(m=>m.uri.authority==='dssh-database').getValue();})).toBe('SELECT 123;');
 const calls=await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_get_capabilities'));expect(calls.length).toBeGreaterThan(0);for(const call of calls)expect(Object.keys(call.args)).toEqual(['target']);
});
test('unknown stored engine keeps its configuration and cannot connect through a fallback',async({page})=>{
 await page.goto('/tests/database/index.html?engine=future-engine');await expect(page.getByRole('button',{name:'连接',exact:true}).first()).toBeDisabled();await page.getByRole('button',{name:'编辑连接',exact:true}).click();const form=page.getByRole('dialog',{name:'编辑数据库连接'});await expect(form).toContainText('future-engine');await expect(form.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(c=>c.command==='database_open_session'))).toBe(false);
});

for(const theme of ['light','dark'])test(`${theme}: custom palette keeps capability content opaque and keyboard accessible`,async({page})=>{
 await page.goto(`/tests/database/index.html?theme=${theme}`);
 await page.evaluate(async()=>{const {appPaletteTokens}=await import('/src/theme/appPalette.ts');for(const [name,value]of Object.entries(appPaletteTokens('#936ac4',document.documentElement.dataset.theme)))document.documentElement.style.setProperty(name,value);});
 await page.getByRole('button',{name:'引擎能力',exact:true}).click();const dialog=page.getByRole('dialog',{name:'数据库引擎能力'});
 await expect(dialog.getByRole('rowheader',{name:'MySQL',exact:true})).toBeVisible();
 expect(await dialog.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
 await dialog.locator('.database-capability-scroll').focus();await expect(dialog.locator('.database-capability-scroll')).toBeFocused();
 await page.screenshot({path:join(tmpdir(),`dssh-database-capabilities-custom-${theme}.png`),animations:'disabled'});
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'引擎能力',exact:true})).toBeFocused();
});

for(const failed of [true,false])test(`stopping a query with unconfirmed permissions: ${failed?'unknown':'confirmed'}`,async({page})=>{
 await page.setViewportSize({width:failed?860:1360,height:780});
 await openExisting(page,`/tests/database/index.html?engine=mysql&hold=1&noCancel=1&theme=${failed?'dark':'light'}${failed?'&stopUnknown=1':''}`);
 await page.evaluate(()=>window.databaseFixture.setSql('SELECT 123;'));
 const run=page.getByRole('button',{name:'运行选区 / 脚本',exact:true});
 await run.click();
 const stop=page.getByRole('toolbar',{name:'Console 操作'}).getByRole('button',{name:'取消',exact:true});
 const gridStop=page.getByRole('button',{name:'取消结果查询'});
 for(const button of [stop,gridStop])await expect(button).toHaveAttribute('title',/权限未确认/);
 const action=failed?gridStop:stop;
 await action.focus();
 await expect(action).toBeFocused();
 await action.press('Enter');
 if(failed){
   await expect(page.locator('.database-query-output').getByRole('alert')).toContainText('无法确认查询已停止');
   await expect(page.locator('.database-query-output').getByRole('alert')).toContainText('重新连接');
   await expect(run).toBeDisabled();
 }else{
   await expect(page.locator('.database-query-status')).toContainText('已取消');
   await expect(page.locator('.database-query-output').getByRole('alert')).toHaveCount(0);
   await expect(run).toBeEnabled();
 }
 await expect(gridStop).toBeDisabled();
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(c=>c.command==='database_execute_query').length)).toBe(1);
});

test('new PostgreSQL defaults to TLS off and retains explicit certificate verification',async({page})=>{
 await page.goto('/tests/database/index.html?theme=light');
 await page.getByRole('button',{name:'新建连接',exact:true}).first().click();
 const form=page.getByRole('dialog',{name:'新建数据库连接'});
 await form.getByRole('tab',{name:'SSH / SSL'}).click();
 const tls=form.getByRole('button',{name:'数据库 TLS',exact:true});
 await expect(tls).toContainText('不加密');
 await expect(form.getByLabel('CA 证书路径')).toHaveCount(0);
 await tls.focus();
 await tls.press('Enter');
 await page.getByRole('option',{name:'加密并验证证书和主机名'}).click();
 await form.getByLabel('CA 证书路径').fill('/synthetic/root.pem');
 await form.getByRole('tab',{name:'常规'}).click();
 await engine(form,page,'SQLite');
 await engine(form,page,'PostgreSQL');
 await form.getByRole('tab',{name:'SSH / SSL'}).click();
 await expect(tls).toContainText('加密并验证证书和主机名');
 await expect(form.getByLabel('CA 证书路径')).toHaveValue('/synthetic/root.pem');
});
