// Manual benchmark. Run with the release lib test binary and database-qa Vite server.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
const driver = spawn(process.argv[2], ['million_row_mysql_first_page','--ignored','--nocapture'], {
  env: {...process.env, DSSH_BENCH_BROWSER:'1'}, stdio:['pipe','pipe','inherit']
});
const lines = createInterface({input:driver.stdout})[Symbol.asyncIterator]();
async function read(prefix) {
  for (;;) {
    const {value,done} = await lines.next();
    if (done) throw new Error('Test driver stopped');
    if (value.startsWith(prefix+' ')) return value.slice(prefix.length+1);
  }
}
try {
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  console.log('Chrome',browser.version());
  await page.exposeFunction('benchRead', async step=>{
    if (!['catalog','page'].includes(step)) throw new Error('Invalid benchmark step');
    driver.stdin.write(step+'\n');
    return read(step==='catalog'?'META':'DATA');
  });
  for (let i=1;i<=30;i++) {
    await read('READY');
    await page.goto('http://127.0.0.1:1539/tests/database/index.html?savedPassword=1');
    const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
    await tree.getByRole('button',{name:'查询控制台',exact:true}).click();
    await page.getByRole('dialog',{name:'查询控制台'}).getByRole('button',{name:'新建 Console',exact:true}).click();
    await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();
    await tree.getByRole('button',{name:'public',exact:true}).click();
    const table=tree.getByRole('button',{name:'orders',exact:true});
    await table.evaluate(button=>{
      const ipc=window.__TAURI_INTERNALS__;
      const original=ipc.invoke.bind(ipc);
      let metadata, start, received;
      ipc.invoke=async (command,args,options)=>{
        const section=args?.request?.query?.section;
        if(command==='database_catalog' && ['columns','indexes'].includes(section)){
          metadata??=window.benchRead('catalog').then(JSON.parse);
          return (await metadata)[section==='columns'?0:1];
        }
        if(command==='database_browse' && !args.request.count){
          if(args.request.limit!==500 || args.request.columns.length!==8) throw new Error('Unexpected page request');
          const data=JSON.parse(await window.benchRead('page'));
          received=performance.now();
          return data;
        }
        return original(command,args,options);
      };
      button.addEventListener('click',()=>{start=performance.now();},{capture:true,once:true});
      const observer=new MutationObserver(()=>{
        if(!received)return;
        const cell=Array.from(document.querySelectorAll('[role=gridcell]')).find(el=>el.textContent==='user_1');
        if(!cell || !cell.getBoundingClientRect().height)return;
        observer.disconnect();
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          const now=performance.now();
          window.benchTiming=[now-start,now-received];
        }));
      });
      observer.observe(document.body,{subtree:true,childList:true,characterData:true});
    });
    await table.click();
    await page.waitForFunction(()=>window.benchTiming,undefined,{timeout:5000}).catch(async err=>{
      console.error((await page.locator('body').innerText()).slice(-600));throw err;
    });
    console.log('UI',i,...await page.evaluate(()=>window.benchTiming));
    driver.stdin.write('done\n');
  }
} finally {
  driver.stdin.end();
  await browser.close();
}
