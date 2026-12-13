import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,expect} from '@playwright/test';

for(const engine of ['mysql','mariadb','postgres'])test(`empty default database displays all visible catalogs (${engine})`,async({page})=>{
 await page.setViewportSize({width:engine==='postgres'?720:1280,height:800});
 await page.goto(`/tests/database/index.html?theme=${engine==='mariadb'?'dark':'light'}&savedPassword=1&emptyDatabase=1&engine=${engine}${engine==='postgres'?'':'&mysqlSchemas=1'}`);
 const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 await tree.getByRole('button',{name:'查询控制台',exact:true}).click();await page.getByRole('dialog',{name:'查询控制台'}).getByRole('button',{name:'新建 Console',exact:true}).click();
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();
 const databases=engine==='postgres'?['fixture','postgres','postgres.public','reporting']:['fixture','information_schema','mysql','performance_schema','sys'];
 for(const name of databases)await expect(tree.getByRole('button',{name:`展开 ${name}`,exact:true})).toBeVisible();
 if(engine!=='postgres'){
   await expect(tree.getByRole('button',{name:'选择显示的数据库，当前显示 5/5',exact:true})).toBeVisible();
   const picker=page.getByRole('button',{name:'当前数据库 / 架构',exact:true});
   await expect(picker).toContainText('选择数据库');
   await picker.click();
   await expect(page.getByRole('option',{name:'fixture',exact:true})).toBeVisible();
 }else{
   await tree.getByRole('button',{name:'展开 postgres',exact:true}).click();
   await expect(tree.getByRole('button',{name:'展开 public',exact:true})).toBeVisible();
   await tree.getByRole('button',{name:'展开 public',exact:true}).click();
   await expect(tree.getByRole('button',{name:'展开 postgres.public',exact:true})).toHaveAttribute('aria-expanded','false');
   await tree.getByRole('button',{name:'打开数据库 reporting',exact:true}).click();
   await expect.poll(()=>page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_open_session').length)).toBe(2);
   const request=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_open_session').at(-1).args.request);
   expect(request.database).toBe('reporting');
   expect(request.sourceSession.sessionId).toBe('session-0');
   expect(request.password).toBeNull();
   await tree.getByRole('button',{name:'展开 reporting',exact:true}).click();
   await expect(tree.getByRole('button',{name:'展开 public',exact:true})).toBeVisible();
   await tree.getByRole('button',{name:'打开数据库 postgres',exact:true}).click();
   await expect(tree.getByRole('button',{name:'打开数据库 reporting',exact:true})).toBeVisible();
   expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_open_session').length)).toBe(2);
 }
 await page.screenshot({path:join(tmpdir(),`dssh-all-databases-${engine}.png`),animations:'disabled'});
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==='database_save_profile'))).toBe(false);
});

test('new connection saves and tests an empty database unchanged',async({page})=>{
 await page.goto('/tests/database/index.html');
 await page.getByRole('button',{name:'新建连接',exact:true}).first().click();
 const form=page.getByRole('dialog',{name:'新建数据库连接'});
 await form.getByLabel('名称',{exact:true}).fill('All databases');
 await form.getByLabel('主机',{exact:true}).fill('database.example.test');
 await form.getByLabel('用户名',{exact:true}).fill('synthetic');
 await expect(form.getByLabel('数据库',{exact:true})).toHaveValue('');
 await form.getByRole('button',{name:'测试连接',exact:true}).click();
 await expect(form.getByRole('status')).toContainText('连接成功');
 await form.getByRole('button',{name:'保存',exact:true}).click();
 await expect(form).toHaveCount(0);
 const calls=await page.evaluate(()=>window.databaseFixture.calls.filter(call=>['database_save_profile','database_test_connection'].includes(call.command)));
 expect(calls).toHaveLength(2);
 for(const call of calls)expect(call.args.request.config.target.database).toBe('');
});


test('all-database mode keeps catalog continuation visible',async({page})=>{
 await page.goto('/tests/database/index.html?savedPassword=1&engine=mysql&emptyDatabase=1&manyDatabases=1');
 const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 await tree.getByRole('button',{name:'查询控制台',exact:true}).click();await page.getByRole('dialog',{name:'查询控制台'}).getByRole('button',{name:'新建 Console',exact:true}).click();
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();
 await tree.getByRole('button',{name:'加载更多数据库',exact:true}).click();
 await expect(tree.getByRole('button',{name:'选择显示的数据库，当前显示 208/208',exact:true})).toBeVisible();
 await expect(tree.getByRole('button',{name:'展开 db_207',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==='database_catalog'&&call.args.request.query.after==='db_199'))).toBe(true);
 expect(await page.evaluate(()=>window.databaseFixture.calls.some(call=>call.command==='database_browse'||call.command==='database_execute_query'))).toBe(false);
});
