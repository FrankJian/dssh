import {test,expect} from '@playwright/test';

async function create(page,url='https://example.test/draft'){
 await page.getByRole('button',{name:'新建请求标签',exact:true}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill(url);
}
async function save(page){await page.getByRole('button',{name:'保存请求',exact:true}).click();await expect(page.locator('.api-workspace')).toHaveAttribute('aria-busy','false');}
const tabs=page=>page.getByRole('tab');

test('new tabs stay out of the tree, rename without saving and disappear on close or reload',async({page})=>{
 await page.goto('/tests/api/index.html');await create(page);
 await expect(page.locator('.api-request-item')).toHaveCount(0);
 await tabs(page).press('F2');const rename=page.getByRole('dialog',{name:'重命名',exact:true});await rename.getByRole('textbox',{name:'节点名称',exact:true}).fill('临时草稿');await rename.getByRole('button',{name:'确定',exact:true}).click();
 await expect(tabs(page)).toHaveText(/临时草稿/);await page.getByRole('button',{name:'关闭请求 临时草稿',exact:true}).click();await expect(tabs(page)).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(0);
 await create(page,'https://example.test/reload-draft');await page.reload();await expect(tabs(page)).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(0);
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).requests)).toEqual([]);
});

test('saved requests survive tab close, copied requests remain temporary and tab restore excludes drafts',async({page})=>{
 await page.goto('/tests/api/index.html');await create(page,'https://saved.test/original');await save(page);await expect(page.locator('.api-request-item')).toHaveCount(1);
 await page.getByRole('button',{name:'复制请求',exact:true}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://unsaved.test/copy');await expect(page.locator('.api-request-item')).toHaveCount(1);await expect(tabs(page)).toHaveCount(2);
 await page.getByRole('button',{name:'关闭请求 新请求 副本',exact:true}).click();await expect(tabs(page)).toHaveCount(1);await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).click();await expect(tabs(page)).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(1);
 await page.locator('.api-request-item').click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://saved.test/original');
 await create(page,'https://unsaved.test/same-name');await page.reload();await expect(tabs(page)).toHaveCount(1);await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://saved.test/original');await expect(page.locator('.api-request-item')).toHaveCount(1);
});

test('closing a running temporary request cancels it and late responses cannot recreate it',async({page})=>{
 await page.addInitScript(()=>{window.cancelledDraft=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
  if(command==='api_send_request')return new Promise(resolve=>{window.finishDraft=()=>resolve({status:200,headers:[],body:'{"late":true}',size:13,elapsedMs:1});});
  if(command==='api_cancel_request'){window.cancelledDraft.push(args.requestId);return null;}return null;
 }};});
 await page.goto('/tests/api/index.html');await create(page);await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.finishDraft)).toBe('function');await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).click();
 await expect(tabs(page)).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>window.cancelledDraft.length)).toBe(1);await page.evaluate(()=>window.finishDraft());
 await create(page);await expect(page.locator('.api-response')).not.toContainText('"late"');await expect(page.locator('.api-request-item')).toHaveCount(0);
});

for(const failure of [false,true])test(`close waits for an in-flight save and uses its actual result (failure=${failure})`,async({page})=>{
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};const text=JSON.stringify({version:3,collections:[{...common,id:'c',name:'Disk',folders:[]}],requests:[],environments:[]});
 await page.addInitScript(({text,failure})=>{window.fileContents=text;window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
  if(command==='api_open_collection_file')return {id:'file',name:'drafts.json',text,version:'1'};
  if(command==='api_save_collection_file')return new Promise((resolve,reject)=>{window.finishSave=()=>{if(failure)reject({code:'api_file_write',message:'保存失败，请重试。'});else{window.fileContents=args.request.text;resolve({id:'file',name:'drafts.json',text:args.request.text,version:'2'});}};});return null;
 }};},{text,failure});
 await page.goto('/tests/api/index.html');await page.getByRole('button',{name:'打开集合',exact:true}).click();await create(page);await page.getByRole('button',{name:'保存请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.finishSave)).toBe('function');await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).dblclick();await expect(tabs(page)).toHaveCount(1);
 await page.evaluate(()=>window.finishSave());await expect(tabs(page)).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(failure?0:1);
 expect(await page.evaluate(()=>JSON.parse(window.fileContents).requests.length)).toBe(failure?0:1);
});

test('collection runs, exports and clones omit temporary tabs without saving their content',async({page})=>{
 await page.addInitScript(()=>{window.sentURLs=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='api_send_request'){window.sentURLs.push(args.request.url);return {status:200,headers:[],body:'{}',size:2,elapsedMs:1};}return null;}};});
 await page.goto('/tests/api/index.html');await create(page,'https://saved.test/original');await save(page);await create(page,'https://unsaved.test/temporary');
 const collection=page.locator('.api-collection > .api-tree-row > .api-tree-label').first();const name=await collection.getAttribute('aria-label');
 await collection.click({button:'right'});await page.getByRole('menuitem',{name:'运行',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.sentURLs)).toEqual(['https://saved.test/original']);
 await collection.click({button:'right'});await page.getByRole('menuitem',{name:'导出 OpenAPI',exact:true}).click();await expect(page.locator('.api-generated')).toContainText('/original');await expect(page.locator('.api-generated')).not.toContainText('/temporary');
 await collection.click({button:'right'});await page.getByRole('menuitem',{name:'克隆',exact:true}).click();
 await expect.poll(()=>page.evaluate(name=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).requests.filter(request=>request.collection===name+' 副本').length,name)).toBe(1);
 await expect(page.locator('.api-request-item')).toHaveCount(2);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).requests.some(request=>request.url.includes('unsaved.test')))).toBe(false);
 await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).last().click();await expect(page.locator('.api-request-item')).toHaveCount(2);
});

test('explicit imports join the saved tree while another temporary tab stays unsaved',async({page})=>{
 await page.goto('/tests/api/index.html');await create(page,'https://unsaved.test/keep-draft');
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};
 const imported={version:3,collections:[{...common,id:'c',name:'Imported',folders:[]}],requests:[{id:'r',collection:'Imported',folder:'',name:'Imported request',method:'GET',url:'https://imported.test/saved',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''}],environments:[]};
 await page.locator('input[type=file]').first().setInputFiles({name:'imported.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(imported))});
 await expect(page.locator('.api-request-item')).toHaveCount(1);await expect(page.locator('.api-request-item')).toContainText('Imported request');await expect(tabs(page)).toHaveCount(2);
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')));expect(saved.requests).toHaveLength(1);expect(saved.requests[0].url).toBe('https://imported.test/saved');
 await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(1);
});

test('a late save and pending close cannot overwrite tabs after a document reload',async({page})=>{
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};const collection={...common,id:'c',name:'Disk',folders:[]};const initial=JSON.stringify({version:3,collections:[collection],requests:[],environments:[]});
 const external=JSON.stringify({version:3,collections:[collection],requests:[{id:'external',collection:'Disk',folder:'',name:'External request',method:'GET',url:'https://external.test',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''}],environments:[]});
 await page.addInitScript(({initial,external})=>{window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
  if(command==='api_open_collection_file')return {id:'file',name:'test.json',text:initial,version:'1'};
  if(command==='api_collection_file_version')return '9';
  if(command==='api_reload_collection_file')return {id:'file',name:'test.json',text:external,version:'9'};
  if(command==='api_save_collection_file')return new Promise(resolve=>{window.finishOldSave=()=>resolve({id:'file',name:'test.json',text:args.request.text,version:'2'});});return null;
 }};},{initial,external});
 await page.goto('/tests/api/index.html');await page.getByRole('button',{name:'打开集合',exact:true}).click();await create(page);await page.getByRole('button',{name:'保存请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>typeof window.finishOldSave)).toBe('function');await page.getByRole('button',{name:'关闭请求 新请求',exact:true}).click();
 await page.getByRole('button',{name:'重新载入',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByRole('tab',{name:'External request',exact:true})).toBeVisible();
 await page.evaluate(()=>window.finishOldSave());await expect(tabs(page)).toHaveCount(1);await expect(page.locator('.api-request-item')).toContainText('External request');await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://external.test');
});

test('failed import commits remain recoverable tabs and only enter the tree after retry succeeds',async({page})=>{
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};const initial=JSON.stringify({version:3,collections:[{...common,id:'c',name:'Disk',folders:[]}],requests:[],environments:[]});
 const imported={version:3,collections:[{...common,id:'imported',name:'Imported',folders:[]}],requests:[{id:'r',collection:'Imported',folder:'',name:'Retry import',method:'GET',url:'https://imported.test/retry',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''}],environments:[]};
 await page.addInitScript(({initial})=>{window.failWrites=true;window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
  if(command==='api_open_collection_file')return {id:'file',name:'test.json',text:initial,version:'1'};
  if(command==='api_save_collection_file'){if(window.failWrites)throw {code:'api_file_write',message:'保存失败，请重试。'};return {id:'file',name:'test.json',text:args.request.text,version:'2'};}return null;
 }};},{initial});
 await page.goto('/tests/api/index.html');await page.getByRole('button',{name:'打开集合',exact:true}).click();await page.locator('input[type=file]').first().setInputFiles({name:'imported.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(imported))});
 await expect(page.getByRole('alert')).toContainText('保存失败');await expect(page.getByRole('tab',{name:'Retry import',exact:true})).toBeVisible();await expect(page.locator('.api-request-item')).toHaveCount(0);
 await page.evaluate(()=>window.failWrites=false);await save(page);await expect(page.locator('.api-request-item')).toContainText('Retry import');await expect(page.getByRole('alert')).toHaveCount(0);
});
