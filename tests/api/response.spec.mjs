import {test,expect} from '@playwright/test';

async function response(page,body=JSON.stringify({data:{items:[{id:7,enabled:false,value:null,'a.b':'正文'},2,3]},message:'ok'})){
 await page.addInitScript(({body})=>{
  window.isTauri=true;window.saveMode='cancel';window.savedResponses=[];window.responseSends=0;
  window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
   if(command==='api_send_request'){window.responseSends++;return {status:200,headers:[['content-type','application/json']],body,elapsedMs:12,size:body.length};}
   if(command==='api_save_response_file'){
    if(window.saveMode==='error')throw {code:'api_response_write',message:'无法保存响应，请检查目录访问权限。'};
    if(window.saveMode==='cancel')return false;
    window.savedResponses.push(args.request);return true;
   }
   return null;
  }};
 },{body});
 await page.goto('/tests/api/index.html');
 await page.locator('.api-workspace').waitFor();
 if(!await page.getByRole('textbox',{name:'请求地址',exact:true}).isVisible()){if(await page.locator('.api-request-item').count())await page.locator('.api-request-item').first().click();else await page.locator('.api-library').getByRole('button',{name:'新建请求',exact:true}).click();}
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/response');
 await page.getByRole('button',{name:'发送请求',exact:true}).click();
 await expect(page.locator('.api-json-body')).toBeVisible();
}

test('response JSON folds, queries and native downloads handle cancel, errors and content',async({page})=>{
 await response(page);
 const json=page.locator('.api-json-body');
 await expect(json).toContainText('"id": 7');
 await page.getByRole('button',{name:'全部折叠 JSON',exact:true}).click();
 await expect(json.getByRole('button',{name:/展开 JSON 节点/})).toHaveCount(1);
 await expect(json).not.toContainText('"id"');
 const root=json.getByRole('button').first();await root.focus();await page.keyboard.press('Enter');
 await expect(root).toHaveAttribute('aria-expanded','true');
 await page.getByRole('button',{name:'全部展开 JSON',exact:true}).click();await expect(json).toContainText('"id": 7');
 await page.getByRole('button',{name:'搜索 JSON 路径',exact:true}).click();
 const query=page.getByRole('textbox',{name:'JSON 路径',exact:true});
 await query.fill(' $.data.items[0] ');await expect(json).toContainText('"enabled": false');await expect(json).not.toContainText('"message"');
 await query.fill(`$["data"].items[0]['a.b']`);await expect(json.locator('code')).toHaveText('"正文"');
 await page.getByRole('button',{name:'下载响应',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'下载文件',exact:true});const filename=dialog.getByRole('textbox',{name:'下载文件名',exact:true});
 await expect(filename).toHaveValue('response.json');await expect(filename).toBeFocused();
 await filename.fill('../invalid.json');await page.keyboard.press('Enter');await expect(dialog.getByRole('alert')).toContainText('有效文件名');
 await filename.fill('my-response.json');await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'下载响应',exact:true})).toBeFocused();
 expect(await page.evaluate(()=>window.savedResponses)).toEqual([]);
 await page.getByRole('button',{name:'下载响应',exact:true}).click();await filename.fill('my-response.json');
 await dialog.getByRole('button',{name:'下载',exact:true}).click();await expect(dialog).toBeVisible();await expect(dialog.getByRole('alert')).toHaveCount(0);
 await page.evaluate(()=>window.saveMode='error');await dialog.getByRole('button',{name:'下载',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('无法保存响应');await expect(filename).toHaveValue('my-response.json');
 await page.evaluate(()=>window.saveMode='save');await filename.focus();await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>window.savedResponses)).toEqual([{name:'my-response.json',contents:'"正文"',encoding:'utf8'}]);
 await expect(page.getByRole('alert')).toHaveCount(0);
 await query.fill('$.missing');await expect(page.locator('.api-response-error')).toContainText('路径不存在');await expect(json).toContainText('"message"');
 await query.fill('$.data[');await expect(page.locator('.api-response-error')).toContainText('路径格式无效');
 await query.fill('');await page.getByRole('radio',{name:'Raw',exact:true}).check();await expect(page.locator('.api-response-content > pre')).toContainText('"data":');await expect(page.getByRole('button',{name:'全部展开 JSON',exact:true})).toHaveCount(0);
});

test('response toolbar stays compact and usable across sizes and colors',async({page})=>{
 await response(page);
 for(const [width,dark,color] of [[1600,false,null],[960,true,'#537c68'],[600,false,'#627dab'],[380,true,null]]){
  await page.setViewportSize({width,height:800});await page.emulateMedia({colorScheme:dark?'dark':'light',reducedMotion:'reduce'});
  await page.evaluate(({color,dark})=>{window.setApiTestSidebar(false);window.setApiTestPalette(color);document.documentElement.dataset.theme=dark?'dark':'light';},{color,dark});
  const tools=page.locator('.api-response-metadata');const bounds=await tools.boundingBox();expect(bounds.height).toBeLessThanOrEqual(74);
  for(const name of ['搜索 JSON 路径','复制响应','下载响应','全部折叠 JSON','弹窗查看结果']){
   const target=page.getByRole('button',{name,exact:true});
   await expect(target).toBeVisible();expect(await target.evaluate(node=>{const box=node.getBoundingClientRect();return node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));})).toBeTruthy();
  }
  await page.screenshot({path:`/tmp/dssh-api-response-${width}.png`});
  await page.getByRole('button',{name:'下载响应',exact:true}).click();const dialog=page.getByRole('dialog',{name:'下载文件',exact:true});
  const box=await dialog.boundingBox();expect(box.width).toBeLessThanOrEqual(width-20);expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBeTruthy();
  await page.screenshot({path:`/tmp/dssh-api-download-${width}.png`,animations:'disabled'});await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 }
});

test('large JSON renders in pages and downloads through browser fallback',async({page})=>{
 await response(page,JSON.stringify({data:Array.from({length:1800},(_,id)=>({id}))}));
 expect(await page.locator('.api-json-line').count()).toBeLessThanOrEqual(1000);
 await page.getByRole('button',{name:'显示更多',exact:true}).click();expect(await page.locator('.api-json-line').count()).toBeGreaterThan(1000);
 await page.getByRole('button',{name:'全部折叠 JSON',exact:true}).click();await expect(page.locator('.api-json-line')).toHaveCount(1);
 await page.evaluate(()=>{delete window.__TAURI_INTERNALS__;delete window.isTauri;});
 await page.getByRole('button',{name:'下载响应',exact:true}).click();const dialog=page.getByRole('dialog',{name:'下载文件',exact:true});await dialog.getByRole('textbox',{name:'下载文件名',exact:true}).fill('items.json');
 const pending=page.waitForEvent('download');await dialog.getByRole('button',{name:'下载',exact:true}).click();const download=await pending;expect(download.suggestedFilename()).toBe('items.json');
 const stream=await download.createReadStream();const chunks=[];for await(const chunk of stream)chunks.push(chunk);
 expect(JSON.parse(Buffer.concat(chunks).toString()).data).toHaveLength(1800);
});

test('search reveals on hover and focus, and result dialog preserves JSON tools while resizing',async({page})=>{
 await page.setViewportSize({width:1400,height:900});await response(page);
 const search=page.getByRole('button',{name:'搜索 JSON 路径',exact:true});const field=page.getByRole('textbox',{name:'JSON 路径',exact:true});const reveal=page.locator('.api-response-search');
 const closed=await reveal.boundingBox();await search.hover();await expect.poll(async()=>(await reveal.boundingBox()).width).toBeGreaterThan(closed.width+60);
 await search.click();await field.fill(' $.data ');await page.getByRole('radio',{name:'Pretty',exact:true}).focus();await expect(field).toHaveValue(' $.data ');
 const open=page.getByRole('button',{name:'弹窗查看结果',exact:true});await open.click();
 const dialog=page.getByRole('dialog',{name:'响应结果',exact:true});await page.keyboard.press('Control+Enter');expect(await page.evaluate(()=>window.responseSends)).toBe(1);await expect(dialog.locator('.api-json-body')).toContainText('"id": 7');await expect(dialog.getByRole('textbox',{name:'JSON 路径',exact:true})).toHaveValue(' $.data ');
 expect(await dialog.locator('.api-json-key').count()).toBeGreaterThan(0);
 await dialog.getByRole('button',{name:'全部折叠 JSON',exact:true}).click();await expect(dialog.locator('.api-json-line')).toHaveCount(1);
 await dialog.getByRole('button',{name:'全部展开 JSON',exact:true}).click();await expect(dialog.locator('.api-json-body')).toContainText('"id": 7');
 const corner=dialog.locator('.api-result-edge--se');const grip=dialog.getByRole('separator',{name:'调整响应弹窗右边缘',exact:true});const before=await dialog.boundingBox();const handle=await corner.boundingBox();
 await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();await page.mouse.move(handle.x+handle.width/2-80,handle.y+handle.height/2-60,{steps:8});await page.mouse.up();
 const smaller=await dialog.boundingBox();expect(smaller.width).toBeLessThan(before.width-60);expect(smaller.height).toBeLessThan(before.height-40);
 await grip.focus();await grip.press('ArrowRight');expect((await dialog.boundingBox()).width).toBeGreaterThan(smaller.width+10);await grip.press('End');
 for(const size of [{width:1400,height:900},{width:600,height:500},{width:380,height:700}]){
  await page.setViewportSize(size);const box=await dialog.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.y).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width);expect(box.y+box.height).toBeLessThanOrEqual(size.height);
  await expect(dialog.getByRole('button',{name:'关闭',exact:true}).last()).toBeVisible();await page.screenshot({path:`/tmp/dssh-api-result-popup-${size.width}.png`,animations:'disabled'});
 }
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(open).toBeFocused();await expect(field).toHaveValue(' $.data ');
 await field.fill('');await page.getByRole('radio',{name:'Pretty',exact:true}).focus();await page.mouse.move(0,0);await expect.poll(async()=>(await reveal.boundingBox()).width).toBeLessThan(35);
});

test('splitter reaches both edges and restores pane content in both orientations',async({page})=>{
 await page.setViewportSize({width:1660,height:900});await response(page);
 const panes=page.locator('.api-panes');const separator=page.getByRole('separator',{name:'调整请求与响应区域',exact:true});
 for(const wide of [true,false]){
  await page.setViewportSize({width:wide?1660:900,height:900});await expect(panes).toHaveAttribute('data-wide',String(wide));
  for(const end of [0,100]){
   const box=await panes.boundingBox();const handle=await separator.boundingBox();await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();
   await page.mouse.move(wide?box.x+(end?box.width:0):handle.x+handle.width/2,wide?handle.y+handle.height/2:box.y+(end?box.height:0),{steps:10});await page.mouse.up();
   await expect(separator).toHaveAttribute('aria-valuenow',String(end));await expect(panes).toHaveAttribute('data-collapsed',end?'response':'request');
   await expect(page.locator(end?'.api-response':'.api-request')).toBeHidden();await separator.dblclick();await expect(separator).toHaveAttribute('aria-valuenow','46');
  }
  await separator.focus();await separator.press('Home');await expect(separator).toHaveAttribute('aria-valuenow','0');await separator.press('End');await expect(separator).toHaveAttribute('aria-valuenow','100');
  await separator.press(wide?'ArrowLeft':'ArrowUp');await expect(separator).toHaveAttribute('aria-valuenow','96');await separator.dblclick();
 }
 await expect(page.locator('.api-json-body')).toContainText('"id": 7');
});

test('result window moves by its title and resizes from every edge without a corner icon',async({page})=>{
 await page.setViewportSize({width:1500,height:1000});await response(page);await page.getByRole('button',{name:'弹窗查看结果',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'响应结果',exact:true});const header=dialog.getByRole('group',{name:'移动响应弹窗',exact:true});
 await expect(dialog.locator('.api-result-resize')).toHaveCount(0);
 async function drag(target,dx,dy){const point=await target.boundingBox();await page.mouse.move(point.x+point.width/2,point.y+point.height/2);await page.mouse.down();await page.mouse.move(point.x+point.width/2+dx,point.y+point.height/2+dy,{steps:8});await page.mouse.up();}
 const original=await dialog.boundingBox();await drag(header,70,40);const moved=await dialog.boundingBox();expect(moved.x).toBeCloseTo(original.x+70,0);expect(moved.y).toBeCloseTo(original.y+40,0);expect(moved.width).toBeCloseTo(original.width,0);
 let before=await dialog.boundingBox();await drag(dialog.locator('.api-result-edge--e'),30,0);let after=await dialog.boundingBox();expect(after.width).toBeCloseTo(before.width+30,0);expect(after.x).toBeCloseTo(before.x,0);
 before=after;await drag(dialog.locator('.api-result-edge--w'),-30,0);after=await dialog.boundingBox();expect(after.width).toBeCloseTo(before.width+30,0);expect(after.x+after.width).toBeCloseTo(before.x+before.width,0);
 before=after;await drag(dialog.locator('.api-result-edge--n'),0,-25);after=await dialog.boundingBox();expect(after.height).toBeCloseTo(before.height+25,0);expect(after.y+after.height).toBeCloseTo(before.y+before.height,0);
 before=after;await drag(dialog.locator('.api-result-edge--s'),0,25);after=await dialog.boundingBox();expect(after.height).toBeCloseTo(before.height+25,0);expect(after.y).toBeCloseTo(before.y,0);
 for(const [edge,dx,dy]of [['nw',15,15],['ne',-15,15],['sw',15,-15],['se',-15,-15]]){before=await dialog.boundingBox();await drag(dialog.locator(`.api-result-edge--${edge}`),dx,dy);after=await dialog.boundingBox();expect(after.width).toBeLessThan(before.width-10);expect(after.height).toBeLessThan(before.height-10);}
 await header.focus();before=await dialog.boundingBox();await header.press('ArrowLeft');await header.press('ArrowUp');after=await dialog.boundingBox();expect(after.x).toBeCloseTo(before.x-20,0);expect(after.y).toBeCloseTo(before.y-20,0);
 await header.press('Home');await page.setViewportSize({width:600,height:500});after=await dialog.boundingBox();expect(after.x).toBeGreaterThanOrEqual(0);expect(after.y).toBeGreaterThanOrEqual(0);expect(after.x+after.width).toBeLessThanOrEqual(600);expect(after.y+after.height).toBeLessThanOrEqual(500);
 await expect(dialog.locator('.api-json-body')).toContainText('"id": 7');await page.screenshot({path:'/tmp/dssh-api-result-edge-resize.png',animations:'disabled'});
 await dialog.getByRole('button',{name:'关闭',exact:true}).first().click();await expect(dialog).toHaveCount(0);
});
