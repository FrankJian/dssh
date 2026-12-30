import {test,expect} from '@playwright/test';
async function requestAction(page,action){
 await page.locator('.api-request-item[aria-current="page"]').click({button:'right'});
 await page.getByRole('menuitem',{name:action,exact:true}).click();
}
async function renameCurrentRequest(page,name){
 if(await page.locator('.api-request-item[aria-current="page"]').count())await requestAction(page,'重命名');else await page.getByRole('tab',{selected:true}).dblclick();
 const dialog=page.getByRole('dialog',{name:'重命名',exact:true});
 await dialog.getByRole('textbox',{name:'节点名称',exact:true}).fill(name);
 await dialog.getByRole('button',{name:'确定',exact:true}).click();
}
async function expectCurrentRequest(page,name){
 await expect(page.getByRole('tab',{name,exact:true})).toHaveAttribute('aria-selected','true');
}
async function enterWorkspace(page){
 await page.goto('/tests/api/index.html');await page.locator('.api-workspace').waitFor();
 if(!await page.getByRole('textbox',{name:'请求地址',exact:true}).isVisible()){if(await page.locator('.api-request-item').count())await page.locator('.api-request-item').first().click();else{await page.locator('.api-library').getByRole('button',{name:'新建请求',exact:true}).click();await saveWorkspace(page);}}
}
async function reloadWorkspace(page){
 await page.reload();await page.locator('.api-workspace').waitFor();
 if(!await page.getByRole('textbox',{name:'请求地址',exact:true}).isVisible()&&await page.locator('.api-request-item').count())await page.locator('.api-request-item').first().click();
}
async function openCollectionFromOverview(page){
 const close=page.locator('.api-request-tab > .icon-button');while(await close.count())await close.first().click();
 await page.getByRole('button',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'打开集合',exact:true}).click();
}
async function saveWorkspace(page){
 const save=page.getByRole('button',{name:'保存请求',exact:true});if(await save.isVisible())await save.click();
 await expect(page.locator('.api-workspace')).toHaveAttribute('aria-busy','false');
}

test('edit, validate, save, restore and responsive themes',async({page})=>{
 await enterWorkspace(page);
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('{{base}}');
 await page.getByRole('button',{name:'发送请求',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('环境变量未定义');
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com');
 await renameCurrentRequest(page,'Health check');
 await page.getByRole('radio',{name:'请求头',exact:true}).check();
 await page.getByRole('combobox',{name:'请求头名称 1',exact:true}).fill('Accept');
 await page.getByRole('combobox',{name:'请求头值 1',exact:true}).fill('application/json');
 await saveWorkspace(page);
 await reloadWorkspace(page);
 await expectCurrentRequest(page,'Health check');
 await page.waitForTimeout(200);
 await page.screenshot({path:'/tmp/dssh-api-dark.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.dataset.theme='light');
 await page.waitForTimeout(200);
 await page.screenshot({path:'/tmp/dssh-api-light.png',fullPage:true});
 await page.evaluate(()=>window.setApiTestPalette('#536eb5'));await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-custom.png',fullPage:true});
 await page.evaluate(()=>window.setApiTestPalette(null));
 await page.setViewportSize({width:600,height:850});await page.waitForTimeout(200);
 await page.screenshot({path:'/tmp/dssh-api-narrow.png',fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
 await requestAction(page,'删除请求');
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('button',{name:'取消',exact:true}).click();
});

test('native response rendering and assertions through mocked IPC',async({page})=>{
 await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:async()=>({status:201,headers:[['content-type','application/json']],body:'{"ok":true}',elapsedMs:12,size:11})};});
 await enterWorkspace(page);
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com');
 await page.getByRole('radio',{name:'断言',exact:true}).check();
 await page.getByRole('spinbutton',{name:'预期状态码',exact:true}).fill('201');
 await page.getByRole('textbox',{name:'正文包含',exact:true}).fill('ok');
 await page.getByRole('button',{name:'发送请求',exact:true}).click();
 await expect(page.locator('.api-metrics')).toContainText('201');
 await expect(page.locator('.api-json-body')).toContainText('"ok": true');
 await page.getByRole('radio',{name:'测试结果',exact:true}).check();
 await expect(page.locator('.api-checks')).toContainText('通过');
});

test('collection scripts, code generation and JSON query work in browser',async({page})=>{
 await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{if(args.request.headers.find(h=>h[0]==='X-Common')?.[1]!=='yes')throw new Error('collection pre script did not run');if(args.request.headers.find(h=>h[0]==='X-Script')?.[1]!=='yes')throw new Error('pre script did not run');return {status:200,headers:[],body:'{"data":{"id":7}}',elapsedMs:2,size:17};}};});
 await enterWorkspace(page);
 await page.getByRole('button',{name:'我的集合 的操作',exact:true}).click();await page.getByRole('menuitem',{name:'设置',exact:true}).click();
 await page.getByRole('dialog').getByRole('radio',{name:'Pre Script',exact:true}).check();
 await page.getByRole('textbox',{name:'公共 preScript',exact:true}).fill("req.setHeader('X-Common', 'yes');");
 await page.getByRole('button',{name:'完成',exact:true}).click();
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com');
 await page.getByRole('radio',{name:'Pre Script',exact:true}).check();
 await page.getByRole('textbox',{name:'preScript',exact:true}).fill("req.setHeader('X-Script', 'yes');");
 await page.getByRole('radio',{name:'Post Script',exact:true}).check();
 await page.getByRole('textbox',{name:'postScript',exact:true}).fill("bru.setVar('id', res.body.data.id); console.log('script complete');");
 await page.getByRole('radio',{name:'Tests',exact:true}).check();
 await page.getByRole('textbox',{name:'scriptTests',exact:true}).fill("test('json value', () => expect(res.body.data.id).to.equal(7));");
 await page.getByRole('button',{name:'发送请求',exact:true}).click();
 await expect(page.locator('.api-metrics')).toContainText('200');
 await page.getByRole('button',{name:'搜索 JSON 路径',exact:true}).click();await page.getByRole('textbox',{name:'JSON 路径',exact:true}).fill('$.data.id');
 await expect(page.locator('.api-json-body code')).toHaveText('7');
 await page.getByRole('radio',{name:'测试结果',exact:true}).check();
 await expect(page.locator('.api-checks')).toContainText('json value');
 await page.getByRole('radio',{name:'代码',exact:true}).check();
 await page.getByRole('button',{name:'生成代码',exact:true}).click();
 await expect(page.locator('.api-generated')).toContainText('curl');
 await page.getByRole('button',{name:'新建集合',exact:true}).click();await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('新集合');await page.getByRole('button',{name:'确定',exact:true}).click();await treeMenu(page,'新集合','设置');
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('button',{name:'新建 Folder',exact:true}).click();
 await page.getByRole('button',{name:'完成',exact:true}).click();
 await expect(page.getByRole('button',{name:'Folder 1',exact:true})).toBeVisible();
});

test('Bruno .bru import survives browser parser bundling',async({page})=>{
 await enterWorkspace(page);
 await page.locator('input[type=file]').first().setInputFiles({name:'sample.bru',mimeType:'text/plain',buffer:Buffer.from('meta {\n name: Sample request\n type: http\n seq: 1\n}\nget {\n url: https://example.com\n body: none\n auth: none\n}\nscript:pre-request {\n req.setHeader("X-Test", "yes");\n}')});
 await expectCurrentRequest(page,'Sample request');
 await page.getByRole('radio',{name:'Pre Script',exact:true}).check();
 await expect(page.getByRole('textbox',{name:'preScript',exact:true})).toHaveValue(/setHeader/);
});

test('disk collection detects external edits and preserves drafts on conflicts',async({page})=>{
 const req={id:'disk-request',collection:'Disk Collection',folder:'',name:'Disk request',method:'GET',url:'https://example.com',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''};
 const text=JSON.stringify({version:2,requests:[req],collections:[{id:'disk-collection',name:'Disk Collection',headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:'',folders:[]}],environments:[]});
 await page.addInitScript(({text})=>{let source=text;let version='v1';window.reloadCount=0;window.changeApiFile=()=>{const doc=JSON.parse(source);doc.requests[0].name='External version';source=JSON.stringify(doc);version='v2';};window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='api_reload_collection_file')window.reloadCount++;if(command==='api_collection_file_version')return String(version);if(command==='api_open_collection_file'||command==='api_reload_collection_file')return {id:'file-handle',name:'workspace.json',text:source,version};if(command==='api_save_collection_file'){if(args.request.expectedVersion!==version)throw {code:'api_file_conflict',message:'集合文件已被外部修改，请先重新载入。'};source=args.request.text;return {id:'file-handle',name:'workspace.json',text:source,version:'v3'};}return null;}};},{text});
 await enterWorkspace(page);
 await openCollectionFromOverview(page);
 await expectCurrentRequest(page,'Disk request');
 await renameCurrentRequest(page,'Unsaved draft');
 await page.evaluate(()=>window.changeApiFile());
 await expect(page.locator('.api-disk-status')).toContainText('外部已修改',{timeout:7000});
 expect(await page.evaluate(()=>window.reloadCount)).toBe(0);
 await page.getByRole('button',{name:'保存请求',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('外部修改');await expectCurrentRequest(page,'Unsaved draft');
 await page.getByRole('button',{name:'重新载入',exact:true}).click();await page.getByRole('button',{name:'确认',exact:true}).click();
 await expectCurrentRequest(page,'External version');
});

test('network configuration and multipart attachments reach native IPC',async({page})=>{
 await page.addInitScript(()=>{window.isTauri=true;window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='api_save_response_file'){window.savedBinary=args.request;return true;}if(command==='api_send_request'){if(args.request.options.timeoutMs!==1500||args.request.options.multipart[0].dataBase64!=='AAH/')throw new Error('Transport options missing');return {status:200,headers:[['content-type','application/octet-stream']],body:'',bodyBase64:'AP8B',isBinary:true,elapsedMs:1,size:3};}return null;}};});
 await enterWorkspace(page);
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com');
 await page.getByRole('radio',{name:'网络',exact:true}).check();await page.getByRole('spinbutton',{name:'请求超时',exact:true}).fill('1500');
 await page.getByRole('radio',{name:'请求体',exact:true}).check();await page.getByRole('button',{name:'请求体格式',exact:true}).click();await page.getByRole('option',{name:'Multipart',exact:true}).click();
 await page.getByRole('button',{name:'添加表单字段',exact:true}).click();await page.getByRole('textbox',{name:'表单名称 1',exact:true}).fill('file');
 await page.getByLabel('表单附件 1',{exact:true}).setInputFiles({name:'fixture.bin',mimeType:'application/octet-stream',buffer:Buffer.from([0,1,255])});
 await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.getByRole('button',{name:'下载原始响应',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'下载原始响应',exact:true}).click();
 const naming=page.getByRole('dialog',{name:'下载文件',exact:true});await expect(naming.getByRole('textbox',{name:'下载文件名',exact:true})).toHaveValue('response.bin');await naming.getByRole('button',{name:'下载',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.savedBinary)).toEqual({name:'response.bin',contents:'AP8B',encoding:'base64'});
});

test('Postman import is intentionally unsupported',async({page})=>{
 await enterWorkspace(page);await page.locator('input[type=file]').first().setInputFiles({name:'postman.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({info:{name:'Postman',schema:'postman'},item:[]}))});await expect(page.getByRole('alert')).toContainText('尚未兼容');
});

test('async script HTTP chains update the outgoing request',async({page})=>{
 await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command!=='api_send_request')return null;if(args.request.url.endsWith('/bootstrap'))return {status:200,headers:[],body:'{"id":7}',elapsedMs:1,size:8};if(args.request.headers.find(h=>h[0]==='X-Bootstrap')?.[1]!=='7')throw new Error('Missing chained result');return {status:200,headers:[],body:'{}',elapsedMs:1,size:2};}};});
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com/main');await page.getByRole('radio',{name:'Pre Script',exact:true}).check();await page.getByRole('textbox',{name:'preScript',exact:true}).fill("const response=await bru.sendRequest({url:'https://example.com/bootstrap'});req.setHeader('X-Bootstrap',String(response.body.id));");await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.locator('.api-metrics')).toContainText('200');
});

test('collection runner iterates CSV rows and generates a redacted report',async({page})=>{
 await page.addInitScript(()=>{window.apiRunUrls=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command!=='api_send_request')return null;window.apiRunUrls.push(args.request.url);return {status:200,headers:[],body:'{}',elapsedMs:1,size:2};}};});
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com/{{itemId}}');await page.getByRole('radio',{name:'运行结果',exact:true}).check();await page.getByLabel('运行数据文件',{exact:true}).setInputFiles({name:'data.csv',mimeType:'text/csv',buffer:Buffer.from('itemId\nfirst\nsecond\n')});await page.getByRole('spinbutton',{name:'迭代次数',exact:true}).fill('2');await treeMenu(page,'我的集合','运行');await expect(page.locator('.api-history>div')).toHaveCount(4);expect(await page.evaluate(()=>window.apiRunUrls)).toEqual(['https://example.com/first','https://example.com/second','https://example.com/first','https://example.com/second']);await page.getByRole('button',{name:'生成报告',exact:true}).click();await expect(page.locator('.api-generated')).toContainText('"total": 4');await expect(page.locator('.api-generated')).not.toContainText('https://example.com');
});

test('adaptive panes resize with keyboard and pointer, and collection disclosure respects reduced motion',async({page})=>{
 await page.setViewportSize({width:1660,height:960});await enterWorkspace(page);
 await expect(page.locator('.api-panes')).toHaveAttribute('data-wide','true');
 const request=page.getByRole('region',{name:'请求编辑区',exact:true});
 const separator=page.getByRole('separator',{name:'调整请求与响应区域',exact:true});
 const before=await request.boundingBox();await separator.focus();await separator.press('ArrowRight');const after=await request.boundingBox();expect(after.width).toBeGreaterThan(before.width+20);
 const handle=await separator.boundingBox();await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();await page.mouse.move(handle.x+handle.width/2-80,handle.y+handle.height/2);await page.mouse.up();expect((await request.boundingBox()).width).toBeLessThan(after.width-40);
 const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-transparency',value:'reduce'}]});expect(await page.evaluate(()=>matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBeTruthy();expect(await page.locator('.api-request').evaluate(el=>getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
 await page.emulateMedia({reducedMotion:'reduce'});await page.getByRole('button',{name:'我的集合',exact:true}).click();await expect(page.getByRole('button',{name:'我的集合',exact:true})).toHaveAttribute('aria-expanded','false');await expect(page.locator('.api-request-item')).toHaveCount(0);await page.getByRole('button',{name:'我的集合',exact:true}).click();
 await page.setViewportSize({width:900,height:900});await expect(page.locator('.api-panes')).toHaveAttribute('data-wide','false');await expect(separator).toHaveAttribute('aria-orientation','horizontal');
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com/preserved');await page.setViewportSize({width:600,height:850});await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.com/preserved');
 await page.evaluate(()=>window.setApiTestSidebar(false));await expect(page.getByRole('complementary')).toBeHidden();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.com/preserved');await page.evaluate(()=>window.setApiTestSidebar(true));
 await expect(page.locator('.api-library-footer')).toHaveCount(0);await expect(page.locator('.api-library').getByRole('button',{name:'集合文件操作',exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

test('designed workspace renders a populated request and formatted response across palettes',async({page})=>{
 const request={id:'orders-list',collection:'订单服务',folder:'',name:'获取订单列表',method:'GET',url:'https://api.example.test/v1/orders',params:[{key:'status',value:'paid',enabled:true},{key:'limit',value:'20',enabled:true},{key:'cursor',value:'',enabled:false}],headers:[{key:'Accept',value:'application/json',enabled:true}],body:'',bodyType:'none',expectedStatus:'200',contains:'',preScript:'',postScript:'',tests:'',docs:''};
 const scope={id:'orders',name:'订单服务',headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:'',folders:[]};
 await page.addInitScript(({request,scope})=>{localStorage.setItem('dssh.api.workspace.v2',JSON.stringify({version:2,requests:[request,{...request,id:'create-order',name:'创建订单',method:'POST',params:[],bodyType:'json',body:'{"items":[]}'},{...request,id:'order-detail',name:'查询订单详情',url:'https://api.example.test/v1/orders/1024',params:[]}],collections:[scope],environments:[{id:'dev',name:'Development',values:[]}]}));window.__TAURI_INTERNALS__={invoke:async()=>({status:200,headers:[['content-type','application/json'],['x-request-id','fixture-request']],body:JSON.stringify({data:[{id:'ORD-1024',customer:'Duo Studio',status:'paid',total:198,currency:'CNY'},{id:'ORD-1025',customer:'Example Team',status:'paid',total:328,currency:'CNY'}],meta:{page:1,limit:20,total:124}},null,2),elapsedMs:186,size:1184})};},{request,scope});
 await page.setViewportSize({width:1660,height:960});await enterWorkspace(page);await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.locator('.api-metrics')).toContainText('200');
 await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-light.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-dark.png',fullPage:true});
 await page.evaluate(()=>window.setApiTestPalette('#536eb5'));await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-custom.png',fullPage:true});
 await page.getByRole('radio',{name:'Pre Script',exact:true}).check();await page.getByRole('textbox',{name:'preScript',exact:true}).fill("const requestId = 'duo-' + Date.now();\nreq.setHeader('X-Request-Id', requestId);\nconsole.log('Request prepared');");await expect(page.locator('.api-code-gutter')).toHaveText('1\n2\n3');
 await page.setViewportSize({width:600,height:850});await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-narrow.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

test('error and waiting states preserve animated feedback regardless of system motion preference',async({page})=>{
 await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:async command=>{if(command==='api_send_request')return new Promise(resolve=>{window.finishApiVisual=()=>resolve({status:200,headers:[],body:'{"ready":true}',elapsedMs:40,size:14});});return null;}};});
 await page.setViewportSize({width:1440,height:900});await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('{{missing}}');await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.getByRole('alert')).toContainText('环境变量未定义');await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-error.png',fullPage:true});
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.com');await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.locator('.api-response-label')).toHaveText('请求中');await expect(page.getByRole('button',{name:'取消',exact:true})).toBeVisible();await page.waitForTimeout(200);await page.screenshot({path:'/tmp/dssh-api-redesign-running.png',fullPage:true});
 await page.emulateMedia({reducedMotion:'reduce'});expect(await page.locator('.api-empty-symbol').evaluate(el=>getComputedStyle(el).animationName)).toBe('api-waiting');await page.evaluate(()=>window.finishApiVisual());await expect(page.locator('.api-metrics')).toContainText('200');
 await page.getByRole('radio',{name:'参数',exact:true}).focus();await page.keyboard.press('ArrowRight');await expect(page.getByRole('radio',{name:'请求头',exact:true})).toBeChecked();
});

test('sidebar omits file actions and parser errors retain neutral wording',async({page})=>{
 await enterWorkspace(page);const sidebar=page.locator('.api-library');await expect(sidebar.getByRole('button',{name:'打开集合文件',exact:true})).toHaveCount(0);await expect(sidebar.getByRole('button',{name:'导入文件',exact:true})).toHaveCount(0);await expect(sidebar.getByRole('button',{name:'集合文件操作',exact:true})).toHaveCount(0);await expect(sidebar.locator('.api-library-footer')).toHaveCount(0);await expect(page.locator('body')).not.toContainText(/bruno/i);
 await page.locator('input[type=file]').first().setInputFiles({name:'invalid.bru',mimeType:'text/plain',buffer:Buffer.from('invalid request syntax')});await expect(page.getByRole('alert')).toContainText('请求文件格式无效');await expect(page.getByRole('alert')).not.toContainText(/bruno/i);
});

async function seedTree(page){
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};
 const first={id:'one',name:'订单服务',...common,folders:[{id:'users',name:'用户',...common},{id:'profiles',name:'用户/资料',...common},{id:'avatars',name:'用户/资料/头像',...common},{id:'groups',name:'用户组',...common}]};
 const second={id:'two',name:'支付服务',...common,folders:[]};
 const base={method:'GET',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''};
 const requests=[{...base,id:'root',collection:'支付服务',folder:'',name:'支付检查',url:'https://example.test/payment'},{...base,id:'child',collection:'订单服务',folder:'用户/资料',name:'用户详情',url:'{{baseUrl}}/profile'},{...base,id:'avatar',collection:'订单服务',folder:'用户/资料/头像',name:'头像详情',url:'https://example.test/avatar'},{...base,id:'sibling',collection:'订单服务',folder:'用户组',name:'用户组详情',url:'https://example.test/groups'}];
 await page.addInitScript(({first,second,requests})=>{if(!localStorage.getItem('dssh.api.workspace.v2'))localStorage.setItem('dssh.api.workspace.v2',JSON.stringify({version:2,collections:[first,second],requests,environments:[{id:'dev',name:'Development',values:[{key:'baseUrl',value:'https://dev.example.test',enabled:true,description:'开发地址'}]}]}));window.apiRequested=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command!=='api_send_request')return null;window.apiRequested.push(args.request.url);return {status:200,headers:[],body:'{"ok":true}',elapsedMs:4,size:11};}};},{first,second,requests});
 await page.goto('/tests/api/index.html');await page.locator('.api-request-item').filter({hasText:'支付检查'}).click();
}
async function treeMenu(page,name,action){await page.getByRole('button',{name,exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:action,exact:true}).click();}

test('nested tree context targets, keyboard, clone, rename, creation and cascading removal',async({page})=>{
 await seedTree(page);
 await page.getByRole('button',{name:'用户',exact:true}).click();await expect(page.getByRole('button',{name:'资料',exact:true})).toBeHidden();await expect(page.getByRole('button',{name:'用户组',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'用户',exact:true}).focus();await page.keyboard.press('ArrowRight');await expect(page.getByRole('button',{name:'资料',exact:true})).toBeVisible();await page.keyboard.press('ArrowRight');await expect(page.getByRole('button',{name:'资料',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+F10');await expect(page.getByRole('menu',{name:'文件夹操作',exact:true})).toBeVisible();await page.keyboard.press('End');await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'资料',exact:true})).toBeFocused();
 await treeMenu(page,'资料','重命名');await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('档案');await page.getByRole('button',{name:'确定',exact:true}).click();await expect(page.getByRole('button',{name:'档案',exact:true})).toBeVisible();
 await treeMenu(page,'用户','克隆');await expect(page.getByRole('button',{name:'用户 副本',exact:true})).toBeVisible();
 await treeMenu(page,'用户 副本','新建文件夹');await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('测试');await page.getByRole('button',{name:'确定',exact:true}).click();
 await treeMenu(page,'测试','新建请求');await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('新请求');await page.getByRole('button',{name:'确定',exact:true}).click();await expectCurrentRequest(page,'新请求');
 await treeMenu(page,'用户 副本','删除文件夹');await page.getByRole('button',{name:'取消',exact:true}).click();await expect(page.getByRole('button',{name:'用户 副本',exact:true})).toBeVisible();
 await treeMenu(page,'用户 副本','删除文件夹');await page.getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByRole('button',{name:'用户 副本',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'档案',exact:true})).toBeVisible();
 await saveWorkspace(page);
 const document=await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')));expect(document.requests.find(r=>r.name==='用户详情').folder).toBe('用户/档案');expect(document.requests.find(r=>r.name==='头像详情').folder).toBe('用户/档案/头像');expect(document.requests.find(r=>r.name==='用户组详情').folder).toBe('用户组');expect(document.requests.some(r=>r.name==='新请求')).toBe(false);
});

test('folder runner and generated exports operate on context target rather than selected request',async({page})=>{
 await seedTree(page);await expectCurrentRequest(page,'支付检查');
 await treeMenu(page,'头像','忽略');await treeMenu(page,'用户','运行');await expect(page.locator('.api-history>div')).toHaveCount(1);await treeMenu(page,'头像','取消忽略');await page.evaluate(()=>window.apiRequested=[]);await treeMenu(page,'用户','运行');await expect(page.locator('.api-history>div')).toHaveCount(2);expect(await page.evaluate(()=>window.apiRequested)).toEqual(['https://dev.example.test/profile','https://example.test/avatar']);
 await treeMenu(page,'订单服务','导出 OpenAPI');await expect(page.locator('.api-generated')).toContainText('openapi');await expect(page.locator('.api-generated')).not.toContainText('/payment');
 await treeMenu(page,'用户','生成文档');await expect(page.locator('.api-generated')).toContainText('用户详情');await expect(page.locator('.api-generated')).not.toContainText('支付检查');
});

test('environment drafts, ordinary/secret values, reset, switching and v3 persistence',async({page})=>{
 await seedTree(page);await page.getByRole('button',{name:'管理环境',exact:true}).click();
 await page.getByRole('textbox',{name:'变量值 1',exact:true}).fill('https://new.example.test');await page.getByRole('textbox',{name:'变量描述 1',exact:true}).fill('新的开发地址');
 await page.getByRole('button',{name:'重置',exact:true}).click();await expect(page.getByRole('textbox',{name:'变量值 1',exact:true})).toHaveValue('https://dev.example.test');
 await page.getByRole('textbox',{name:'变量值 1',exact:true}).fill('https://new.example.test');await page.getByRole('textbox',{name:'变量描述 1',exact:true}).fill('新的开发地址');await page.getByRole('button',{name:'保存环境',exact:true}).click();
 await page.getByRole('radio',{name:'敏感变量',exact:true}).check();await page.getByRole('button',{name:'添加敏感变量',exact:true}).click();await page.getByRole('textbox',{name:'变量名称 2',exact:true}).fill('apiToken');await page.getByLabel('变量值 2',{exact:true}).fill('fixture-session-only');await expect(page.getByLabel('变量值 2',{exact:true})).toHaveAttribute('type','password');await page.getByRole('button',{name:'保存环境',exact:true}).click();
 await page.getByRole('button',{name:'复制环境',exact:true}).click();await expect(page.getByRole('textbox',{name:'环境名称',exact:true})).toHaveValue('Development 副本');await expect(page.getByLabel('变量值 2',{exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'启用环境 Development 副本',exact:true}).click();await expect(page.getByRole('button',{name:'当前环境',exact:true})).toContainText('Development 副本');
 await page.getByRole('textbox',{name:'环境名称',exact:true}).fill('Staging');await page.getByRole('button',{name:'保存环境',exact:true}).click();await page.getByRole('textbox',{name:'搜索环境',exact:true}).fill('Staging');await expect(page.locator('.api-env-list-row')).toHaveCount(1);await page.getByRole('textbox',{name:'搜索环境',exact:true}).fill('');
 await saveWorkspace(page);const stored=await page.evaluate(()=>localStorage.getItem('dssh.api.workspace.v2'));expect(stored).not.toContain('fixture-session-only');expect(JSON.parse(stored).version).toBe(3);
 await reloadWorkspace(page);await page.getByRole('button',{name:'管理环境',exact:true}).click();await expect(page.getByRole('textbox',{name:'变量值 1',exact:true})).toHaveValue('https://new.example.test');await expect(page.getByRole('textbox',{name:'变量描述 1',exact:true})).toHaveValue('新的开发地址');await page.getByRole('radio',{name:'敏感变量',exact:true}).check();await expect(page.getByLabel('变量值 2',{exact:true})).toHaveValue('');
});

test('tree and environment workspaces remain usable across appearance and narrow layout',async({page})=>{
 await page.setViewportSize({width:1500,height:960});await seedTree(page);await treeMenu(page,'订单服务','新建文件夹');await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('用户');await page.getByRole('button',{name:'确定',exact:true}).click();await expect(page.getByRole('dialog').getByRole('alert')).toContainText('存在');await page.getByRole('button',{name:'取消',exact:true}).click();
 await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-tree-light.png',fullPage:true});
 await page.getByRole('button',{name:'订单服务',exact:true}).click({button:'right'});await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-tree-menu.png',fullPage:true});await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'管理环境',exact:true}).click();await page.getByRole('button',{name:'添加变量',exact:true}).click();await page.getByRole('textbox',{name:'变量名称 2',exact:true}).fill('tenant');await page.getByRole('textbox',{name:'变量值 2',exact:true}).fill('duo-studio');await page.getByRole('textbox',{name:'变量描述 2',exact:true}).fill('租户标识');
 await page.screenshot({path:'/tmp/dssh-api-environment-light.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-environment-dark.png',fullPage:true});
 await page.evaluate(()=>window.setApiTestPalette('#536eb5'));await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-environment-custom.png',fullPage:true});
 await page.emulateMedia({reducedMotion:'reduce'});await page.setViewportSize({width:600,height:850});await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-environment-narrow.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await expect(page.getByRole('button',{name:'保存环境',exact:true})).toBeVisible();
});

test('environment drafts do not affect requests before apply; exported and imported secrets remain empty',async({page})=>{
 await seedTree(page);await page.locator('.api-request-item').filter({hasText:'用户详情'}).click();await page.getByRole('button',{name:'管理环境',exact:true}).click();
 await page.getByRole('textbox',{name:'变量值 1',exact:true}).fill('https://draft.example.test');await page.getByRole('button',{name:'返回请求',exact:true}).click();await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.locator('.api-metrics')).toContainText('200');expect(await page.evaluate(()=>window.apiRequested)).toEqual(['https://dev.example.test/profile']);
 await page.getByRole('button',{name:'管理环境',exact:true}).click();await expect(page.getByRole('textbox',{name:'变量值 1',exact:true})).toHaveValue('https://draft.example.test');await page.getByRole('button',{name:'保存环境',exact:true}).click();
 await page.getByRole('radio',{name:'敏感变量',exact:true}).check();await page.getByRole('button',{name:'添加敏感变量',exact:true}).click();await page.getByRole('textbox',{name:'变量名称 2',exact:true}).fill('token');await page.getByLabel('变量值 2',{exact:true}).fill('fixture-secret-value');await page.getByRole('button',{name:'保存环境',exact:true}).click();
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'导出环境',exact:true}).click();const download=await downloadPromise;const stream=await download.createReadStream();const chunks=[];for await(const chunk of stream)chunks.push(chunk);const exported=Buffer.concat(chunks).toString();expect(exported).not.toContain('fixture-secret-value');expect(exported).toContain('https://draft.example.test');
 await page.locator('.api-environments input[type=file]').setInputFiles({name:'environments.json',mimeType:'application/json',buffer:Buffer.from(exported)});await expect(page.getByRole('textbox',{name:'环境名称',exact:true})).toHaveValue('Development 2');await expect(page.getByLabel('变量值 2',{exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'返回请求',exact:true}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('{{baseUrl}}/profile?token={{token}}');await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.apiRequested.at(-1))).toBe('https://draft.example.test/profile?token=fixture-secret-value');
 await page.getByRole('button',{name:'管理环境',exact:true}).click();await page.getByRole('textbox',{name:'环境名称',exact:true}).fill('Development');await page.getByRole('button',{name:'保存环境',exact:true}).click();await expect(page.getByRole('alert')).toContainText('已存在');await expect(page.getByRole('textbox',{name:'环境名称',exact:true})).toHaveValue('Development');
});

test('right-click deletion removes the targeted request and leaves the last-request collection empty',async({page})=>{
 await enterWorkspace(page);
 await page.locator('.api-request-item').click({button:'right'});await page.getByRole('menuitem',{name:'删除请求',exact:true}).click();
 await page.getByRole('button',{name:'取消',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(1);
 await page.locator('.api-request-item').click({button:'right'});await page.getByRole('menuitem',{name:'删除请求',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:/^(确认|删除)$/}).click();await expect(page.locator('.api-request-item')).toHaveCount(0);await expect(page.getByRole('region',{name:'空请求集合',exact:true}).getByRole('button',{name:'新建请求',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'新建请求标签',exact:true})).toBeFocused();
 await page.screenshot({path:'/tmp/dssh-api-empty-dark.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.screenshot({path:'/tmp/dssh-api-empty-light.png',fullPage:true});await page.setViewportSize({width:600,height:850});await page.screenshot({path:'/tmp/dssh-api-empty-narrow.png',fullPage:true});
 await saveWorkspace(page);await reloadWorkspace(page);await expect(page.locator('.api-request-item')).toHaveCount(0);
 await page.getByRole('button',{name:'新建请求标签',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(0);await saveWorkspace(page);await expect(page.locator('.api-request-item')).toHaveCount(1);
});

test('right-click deletion targets inactive and current requests and preserves the empty state',async({page})=>{
 await seedTree(page);await expectCurrentRequest(page,'支付检查');
 const target=page.locator('.api-request-item').filter({hasText:'用户详情'});await target.click({button:'right'});await page.getByRole('menuitem',{name:'删除请求',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('用户详情');await page.getByRole('dialog').getByRole('button',{name:'删除',exact:true}).click();await expect(target).toHaveCount(0);await expectCurrentRequest(page,'支付检查');
 await saveWorkspace(page);const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')));expect(stored.requests).toHaveLength(3);expect(stored.requests.some(r=>r.name==='支付检查')).toBe(true);
 await page.evaluate(()=>localStorage.removeItem('dssh.api.workspace.v2'));await enterWorkspace(page);
 // The seed recreates multiple requests; use a fresh v3 document containing one request.
 await page.evaluate(()=>{const doc=JSON.parse(localStorage.getItem('dssh.api.workspace.v2'));doc.version=3;doc.requests=doc.requests.slice(0,1);localStorage.setItem('dssh.api.workspace.v2',JSON.stringify(doc));});await reloadWorkspace(page);
 await requestAction(page,'删除请求');await page.getByRole('dialog').getByRole('button',{name:'删除',exact:true}).click();await expect(page.getByRole('region',{name:'空请求集合',exact:true})).toBeVisible();await expect(page.locator('.api-request-item')).toHaveCount(0);
 await page.keyboard.press('Control+Enter');expect(await page.evaluate(()=>window.apiRequested)).toEqual([]);
});

test('deleting the last populated folder or collection never creates replacement requests',async({page})=>{
 await seedTree(page);
 await page.evaluate(()=>{const doc=JSON.parse(localStorage.getItem('dssh.api.workspace.v2'));doc.version=3;doc.collections=doc.collections.filter(c=>c.name==='订单服务');doc.requests=doc.requests.filter(r=>r.name==='头像详情');localStorage.setItem('dssh.api.workspace.v2',JSON.stringify(doc));});await reloadWorkspace(page);
 await treeMenu(page,'用户','删除文件夹');await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(1);
 await treeMenu(page,'用户','删除文件夹');await page.getByRole('dialog').getByRole('button',{name:'确认',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(0);await expect(page.getByRole('button',{name:'用户',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'用户组',exact:true})).toBeVisible();await expect(page.getByRole('region',{name:'空请求集合',exact:true})).toBeVisible();
 await saveWorkspace(page);await reloadWorkspace(page);await expect(page.locator('.api-request-item')).toHaveCount(0);await expect(page.getByRole('button',{name:'订单服务',exact:true})).toBeVisible();
 await treeMenu(page,'订单服务','移除集合');await page.getByRole('dialog').getByRole('button',{name:'确认',exact:true}).click();await expect(page.getByRole('treeitem')).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(0);
 await saveWorkspace(page);await reloadWorkspace(page);await expect(page.getByRole('treeitem')).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(0);
 await page.getByRole('button',{name:'新建请求标签',exact:true}).click();await expect(page.locator('.api-request-item')).toHaveCount(0);await saveWorkspace(page);await expect(page.locator('.api-request-item')).toHaveCount(1);
});

test('own script placeholder executes and extracts a response variable for the next request',async({page})=>{
 await page.addInitScript(()=>{window.apiScriptUrls=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command!=='api_send_request')return null;window.apiScriptUrls.push(args.request.url);return {status:200,headers:[],body:'{"token":"sample-value"}',elapsedMs:1,size:24};}};});
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/bootstrap');await page.getByRole('radio',{name:'Post Script',exact:true}).check();
 const editor=page.getByRole('textbox',{name:'postScript',exact:true});await expect(editor).toHaveAttribute('placeholder',"duo.setVar('token', res.body.token);");await editor.fill(await editor.getAttribute('placeholder'));
 await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect(page.locator('.api-metrics')).toContainText('200');await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/{{token}}');await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.apiScriptUrls)).toEqual(['https://example.test/bootstrap','https://example.test/sample-value']);
});

test('parameter table checkboxes, descriptions and continuous blank rows preserve request semantics',async({page})=>{
 await page.addInitScript(()=>{window.paramUrls=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command!=='api_send_request')return null;window.paramUrls.push(args.request.url);return {status:200,headers:[],body:'{}',elapsedMs:1,size:2};}};});
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/items');await page.getByRole('textbox',{name:'查询参数名称 1',exact:true}).fill('q');await page.getByRole('textbox',{name:'查询参数值 1',exact:true}).fill('sample');await page.getByRole('textbox',{name:'查询参数描述 1',exact:true}).fill('搜索关键词');await expect(page.getByRole('textbox',{name:'查询参数名称 2',exact:true})).toHaveValue('');
 const enabled=page.getByRole('checkbox',{name:'启用第 1 行',exact:true});await expect(enabled).toBeChecked();await enabled.focus();await page.keyboard.press('Space');await expect(enabled).not.toBeChecked();await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.paramUrls)).toEqual(['https://example.test/items']);
 await enabled.check();await page.getByRole('button',{name:'发送请求',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.paramUrls.at(-1))).toBe('https://example.test/items?q=sample');await saveWorkspace(page);await reloadWorkspace(page);await expect(page.getByRole('textbox',{name:'查询参数描述 1',exact:true})).toHaveValue('搜索关键词');
 await page.getByRole('button',{name:'移除第 1 行',exact:true}).click();await expect(page.getByRole('checkbox',{name:'启用第 1 行',exact:true})).toHaveCount(0);await expect(page.getByRole('textbox',{name:'查询参数名称 1',exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'管理环境',exact:true}).click();await page.getByRole('button',{name:'添加环境变量',exact:true}).click();await page.getByRole('textbox',{name:'变量名称 1',exact:true}).fill('base');await page.getByRole('textbox',{name:'变量值 1',exact:true}).fill('https://example.test');const env=page.getByRole('checkbox',{name:'启用环境变量 1',exact:true});await env.uncheck();await page.getByRole('button',{name:'保存环境',exact:true}).click();await expect(env).not.toBeChecked();
});

test('address bar generates code, switches language and saves without sending requests',async({page})=>{
 await page.addInitScript(()=>{window.sentFromToolbar=0;window.__TAURI_INTERNALS__={invoke:async command=>{if(command==='api_send_request')window.sentFromToolbar++;return null;}};});
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/items');await renameCurrentRequest(page,'工具栏请求');
 await page.getByRole('radio',{name:'Pre Script',exact:true}).check();await page.getByRole('textbox',{name:'preScript',exact:true}).fill("throw new Error('must not execute during generation');");
 const code=page.getByRole('button',{name:'生成请求代码',exact:true});const save=page.getByRole('button',{name:'保存请求',exact:true});const copy=page.locator('.api-address').getByRole('button',{name:'复制请求',exact:true});expect((await code.boundingBox()).x).toBeLessThan((await copy.boundingBox()).x);expect((await copy.boundingBox()).x).toBeLessThan((await save.boundingBox()).x);
 await code.click();const dialog=page.getByRole('dialog',{name:'生成请求代码',exact:true});await expect(dialog.getByLabel('请求代码',{exact:true})).toContainText('curl');await dialog.getByRole('button',{name:'代码语言',exact:true}).click();await page.getByRole('option',{name:'Python · requests',exact:true}).click();await expect(dialog.getByLabel('请求代码',{exact:true})).toContainText('import requests');
 await page.screenshot({path:'/tmp/dssh-api-code-dialog-dark.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.screenshot({path:'/tmp/dssh-api-code-dialog-light.png',fullPage:true});await page.setViewportSize({width:600,height:850});await page.screenshot({path:'/tmp/dssh-api-code-dialog-narrow.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
 await dialog.getByRole('button',{name:'下载',exact:true}).click();const naming=page.getByRole('dialog',{name:'下载文件',exact:true});await expect(naming.getByRole('textbox',{name:'下载文件名',exact:true})).toHaveValue('request.py');
 const downloading=page.waitForEvent('download');await naming.getByRole('button',{name:'下载',exact:true}).click();expect((await downloading).suggestedFilename()).toBe('request.py');await expect(dialog.getByRole('button',{name:'下载',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(code).toBeFocused();
 expect(await page.evaluate(()=>window.sentFromToolbar)).toBe(0);await save.click();await reloadWorkspace(page);await expectCurrentRequest(page,'工具栏请求');expect(await page.evaluate(()=>window.sentFromToolbar)).toBe(0);
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('{{missing}}');await code.click();await expect(page.getByRole('dialog').getByRole('alert')).toContainText('环境变量未定义');await page.keyboard.press('Escape');
 await copy.click();await expectCurrentRequest(page,'工具栏请求 副本');await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('{{missing}}');await page.getByRole('radio',{name:'Pre Script',exact:true}).check();await expect(page.getByRole('textbox',{name:'preScript',exact:true})).toHaveValue(/must not execute/);expect(await page.evaluate(()=>window.sentFromToolbar)).toBe(0);
});

async function createCollectionFromToolbar(page,name){await page.locator('.api-library').getByRole('button',{name:'新建集合',exact:true}).click();await expect(page.getByRole('dialog',{name:'新建集合',exact:true})).toBeVisible();await page.getByRole('textbox',{name:'节点名称',exact:true}).fill(name);await page.getByRole('button',{name:'确定',exact:true}).click();await expect(page.locator('.api-workspace')).toHaveAttribute('aria-busy','false');}
async function createFolderFromToolbar(page,name){await page.locator('.api-library').getByRole('button',{name:'新建文件夹',exact:true}).click();await page.getByRole('textbox',{name:'节点名称',exact:true}).fill(name);await page.getByRole('button',{name:'确定',exact:true}).click();await expect(page.locator('.api-workspace')).toHaveAttribute('aria-busy','false');}

test('overview, icon creation, animated search and request tabs follow the workbench state',async({page})=>{
 await page.goto('/tests/api/index.html');await expect(page.getByRole('button',{name:'总览',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByRole('button',{name:'环境',exact:true})).toBeVisible();await expect(page.getByRole('tab')).toHaveCount(0);await expect(page.getByRole('button',{name:'运行 Collection',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:/保存集合/})).toHaveCount(0);
 await createCollectionFromToolbar(page,'账户服务');await createFolderFromToolbar(page,'用户');await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).collections[0].folders[0].name)).toBe('用户');await treeMenu(page,'账户服务','生成文档');await expect(page.getByRole('dialog',{name:'生成的文件',exact:true})).toContainText('账户服务');await page.keyboard.press('Escape');await expect(page.getByRole('tab')).toHaveCount(0);
 await page.locator('.api-library').getByRole('button',{name:'新建请求',exact:true}).click();await renameCurrentRequest(page,'登录');await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/login');await expect(page.getByRole('tab')).toHaveCount(1);await expect(page.getByRole('button',{name:'总览',exact:true})).toHaveCount(0);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).requests.length)).toBe(0);await expect(page.locator('.api-request-item')).toHaveCount(0);await saveWorkspace(page);
 const search=page.locator('.api-search-reveal');const closed=await search.boundingBox();await page.locator('.api-library').getByRole('button',{name:'搜索请求',exact:true}).hover();await page.waitForTimeout(200);expect((await search.boundingBox()).width).toBeGreaterThan(closed.width+80);await page.getByRole('textbox',{name:'搜索请求',exact:true}).fill('登录');await expect(page.locator('.api-request-item')).toHaveCount(1);await page.getByRole('textbox',{name:'搜索请求',exact:true}).fill('');await page.getByRole('textbox',{name:'请求地址',exact:true}).click();await page.mouse.move(700,400);await page.waitForTimeout(200);expect((await search.boundingBox()).width).toBeLessThan(40);
 await page.getByRole('button',{name:'关闭请求 登录',exact:true}).click();await expect(page.getByRole('button',{name:'总览',exact:true})).toBeVisible();await page.locator('.api-request-item').filter({hasText:'登录'}).click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.test/login');
 await page.getByRole('button',{name:'新建请求标签',exact:true}).click();await renameCurrentRequest(page,'查询用户');await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/users');await expect(page.getByRole('tab')).toHaveCount(2);await page.getByRole('tab').first().focus();await page.keyboard.press('End');await expect(page.getByRole('tab').last()).toBeFocused();
 await expect(page.locator('.api-request-item')).toHaveCount(1);await page.getByRole('button',{name:'关闭请求 查询用户',exact:true}).click();await expect(page.getByRole('tab',{name:'查询用户',exact:true})).toHaveCount(0);await expect(page.locator('.api-request-item')).toHaveCount(1);await page.getByRole('button',{name:'关闭请求 登录',exact:true}).click();await expect(page.getByRole('button',{name:'环境',exact:true})).toBeVisible();await page.getByRole('button',{name:'环境',exact:true}).click();await expect(page.getByRole('region',{name:'环境管理',exact:true})).toBeVisible();
 await page.emulateMedia({reducedMotion:'reduce'});expect(await search.evaluate(el=>getComputedStyle(el).transitionDuration)).toBe('0.18s, 0.15s, 0.15s');
});

test('structural autosave and single-request shortcuts never commit another request draft',async({page})=>{
 await seedTree(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://draft.test/payment');await page.locator('.api-request-item').filter({hasText:'用户详情'}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://saved.test/profile');
 await page.getByRole('button',{name:'用户组',exact:true}).click();await createFolderFromToolbar(page,'自动目录');let doc=await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')));expect(doc.requests.find(r=>r.name==='支付检查').url).toBe('https://example.test/payment');expect(doc.requests.find(r=>r.name==='用户详情').url).toBe('{{baseUrl}}/profile');
 await page.getByRole('textbox',{name:'请求地址',exact:true}).focus();await page.keyboard.press('Control+s');await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')).requests.find(r=>r.name==='用户详情').url)).toBe('https://saved.test/profile');doc=await page.evaluate(()=>JSON.parse(localStorage.getItem('dssh.api.workspace.v2')));expect(doc.requests.find(r=>r.name==='支付检查').url).toBe('https://example.test/payment');
 await page.getByRole('button',{name:'关闭请求 支付检查',exact:true}).click();await page.locator('.api-request-item').filter({hasText:'支付检查'}).click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://draft.test/payment');await page.reload();await page.locator('.api-request-item').filter({hasText:'支付检查'}).click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.test/payment');await expect(page.getByRole('button',{name:'自动目录',exact:true})).toBeVisible();
});

test('overview and open-request layouts render across palettes and narrow widths',async({page})=>{
 await page.setViewportSize({width:1500,height:960});await seedTree(page);await page.getByRole('button',{name:'关闭请求 支付检查',exact:true}).click();await expect(page.getByRole('button',{name:'总览',exact:true})).toBeVisible();await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-overview-light.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-overview-dark.png',fullPage:true});
 await page.locator('.api-request-item').filter({hasText:'用户详情'}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://api.example.test/users');await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-tabs-dark.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-tabs-light.png',fullPage:true});await page.evaluate(()=>window.setApiTestPalette('#536eb5'));await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-tabs-custom.png',fullPage:true});await page.setViewportSize({width:600,height:850});await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-tabs-narrow.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await expect(page.getByRole('button',{name:'保存请求',exact:true})).toBeVisible();await page.getByRole('button',{name:'关闭请求 用户详情',exact:true}).click();await page.waitForTimeout(180);await page.screenshot({path:'/tmp/dssh-api-overview-narrow.png',fullPage:true});
});

test('file-bound structural autosave serializes versions and preserves drafts on conflicts',async({page})=>{
 const common={headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''};const collection={...common,id:'c',name:'File Collection',folders:[]};const req={id:'a',collection:collection.name,folder:'',name:'File request',method:'GET',url:'https://saved.test/original',params:[],headers:[],body:'',bodyType:'none',expectedStatus:'',contains:'',preScript:'',postScript:'',tests:'',docs:''};const text=JSON.stringify({version:3,collections:[collection],requests:[req],environments:[]});
 await page.addInitScript(({text})=>{let source=text;let version=1;window.fileWrites=[];window.changeFileExternally=()=>{version+=10;};window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='api_collection_file_version')return String(version);if(command==='api_open_collection_file'||command==='api_reload_collection_file')return {id:'file',name:'test.json',text:source,version:String(version)};if(command==='api_save_collection_file'){await new Promise(resolve=>setTimeout(resolve,30));if(args.request.expectedVersion!==String(version))throw {code:'api_file_conflict',message:'集合文件已被外部修改，请先重新载入。'};source=args.request.text;window.fileWrites.push({expected:args.request.expectedVersion,document:JSON.parse(source)});version++;return {id:'file',name:'test.json',text:source,version:String(version)};}return null;}};},{text});
 await page.goto('/tests/api/index.html');await openCollectionFromOverview(page);await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://saved.test/original');await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://draft.test/changed');
 await page.locator('.api-library').getByRole('button',{name:'新建文件夹',exact:true}).click();await page.getByRole('textbox',{name:'节点名称',exact:true}).fill('Auto');await page.getByRole('button',{name:'确定',exact:true}).click();await page.keyboard.press('Control+s');
 await expect.poll(()=>page.evaluate(()=>window.fileWrites.length)).toBe(2);const writes=await page.evaluate(()=>window.fileWrites);expect(writes[0].expected).toBe('1');expect(writes[1].expected).toBe('2');expect(writes[0].document.requests[0].url).toBe('https://saved.test/original');expect(writes[1].document.requests[0].url).toBe('https://draft.test/changed');
 await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://draft.test/retained');await page.evaluate(()=>window.changeFileExternally());await createFolderFromToolbar(page,'Conflict');await expect(page.getByRole('alert')).toContainText('外部修改');await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://draft.test/retained');expect(await page.evaluate(()=>window.fileWrites.length)).toBe(2);
});

test('saved requests with identical names restore as separate tabs after reload',async({page})=>{
 await page.goto('/tests/api/index.html');await createCollectionFromToolbar(page,'重复名称');await page.locator('.api-library').getByRole('button',{name:'新建请求',exact:true}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/first');await saveWorkspace(page);await page.getByRole('button',{name:'新建请求标签',exact:true}).click();await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/second');await saveWorkspace(page);await expect(page.getByRole('tab')).toHaveCount(2);await page.reload();await expect(page.getByRole('tab')).toHaveCount(2);await page.getByRole('tab').first().click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.test/first');await page.getByRole('tab').last().click();await expect(page.getByRole('textbox',{name:'请求地址',exact:true})).toHaveValue('https://example.test/second');
});

test('open request tabs display only request names and update immediately on rename',async({page})=>{
 await seedTree(page);await page.locator('.api-request-item').filter({hasText:'用户详情'}).click();
 await expect(page.getByRole('tab')).toHaveCount(2);await expect(page.getByRole('tab',{name:'支付检查',exact:true})).toBeVisible();await expect(page.getByRole('tab',{name:'用户详情',exact:true})).toHaveAttribute('aria-selected','true');await expect(page.getByRole('tablist',{name:'请求标签',exact:true})).not.toContainText('GET');
 await renameCurrentRequest(page,'获取当前用户');await expect(page.getByRole('tab',{name:'用户详情',exact:true})).toHaveCount(0);await expect(page.getByRole('tab',{name:'获取当前用户',exact:true})).toBeVisible();await page.getByRole('tab',{name:'支付检查',exact:true}).click();await expectCurrentRequest(page,'支付检查');
 await page.getByRole('button',{name:'关闭请求 支付检查',exact:true}).click();await expect(page.getByRole('tab')).toHaveCount(1);await expect(page.getByRole('tab',{name:'获取当前用户',exact:true})).toHaveAttribute('aria-selected','true');await page.screenshot({path:'/tmp/dssh-api-request-names.png',fullPage:true});
});

test('code dialog error layout reserves room for every language and keeps actions aligned',async({page})=>{
 await page.setViewportSize({width:1000,height:600});await enterWorkspace(page);await page.getByRole('button',{name:'生成请求代码',exact:true}).click();const dialog=page.getByRole('dialog',{name:'生成请求代码',exact:true});await expect(dialog.getByRole('alert')).toContainText('有效的 HTTP(S) 请求地址');await expect(dialog.getByRole('button',{name:'复制',exact:true})).toBeDisabled();await expect(dialog.getByRole('button',{name:'下载',exact:true})).toBeDisabled();
 await dialog.getByRole('button',{name:'代码语言',exact:true}).click();await expect(dialog.getByRole('option')).toHaveCount(6);const last=dialog.getByRole('option',{name:'HTTP · Raw',exact:true});const option=await last.boundingBox();const footer=await dialog.locator('.app-dialog__footer').boundingBox();expect(option.y+option.height).toBeLessThanOrEqual(footer.y);expect(await last.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();await last.click();
 await page.setViewportSize({width:900,height:400});await dialog.getByRole('button',{name:'代码语言',exact:true}).click();await dialog.getByRole('option',{name:'Shell · curl',exact:true}).click();await expect(dialog.getByRole('button',{name:'代码语言',exact:true})).toContainText('curl');await page.screenshot({path:'/tmp/dssh-api-code-error-layout.png',fullPage:true});const bounds=await dialog.boundingBox();expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.y+bounds.height).toBeLessThanOrEqual(400);await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'生成请求代码',exact:true})).toBeFocused();
});

test('code preview alone scrolls while toolbar and footer remain visible across layouts',async({page})=>{
 await seedTree(page);await page.evaluate(()=>{const doc=JSON.parse(localStorage.getItem('dssh.api.workspace.v2'));const r=doc.requests.find(r=>r.name==='支付检查');r.headers=Array.from({length:100},(_,i)=>({key:'X-Example-'+i,value:'sample-'+i,enabled:true}));r.url='https://example.test/'+ 'long-path/'.repeat(120);localStorage.setItem('dssh.api.workspace.v2',JSON.stringify(doc));});await reloadWorkspace(page);await page.setViewportSize({width:1280,height:900});await page.getByRole('button',{name:'生成请求代码',exact:true}).click();const dialog=page.getByRole('dialog',{name:'生成请求代码',exact:true});const pre=dialog.getByLabel('请求代码',{exact:true});
 expect((await dialog.boundingBox()).width).toBeGreaterThan(700);expect(await pre.evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollWidth>el.clientWidth)).toBeTruthy();const before=await dialog.locator('.app-dialog__footer').boundingBox();await pre.evaluate(el=>{el.scrollTop=el.scrollHeight;el.scrollLeft=el.scrollWidth;});const after=await dialog.locator('.app-dialog__footer').boundingBox();expect(after.y).toBe(before.y);await expect(dialog.getByRole('button',{name:'复制',exact:true})).toBeVisible();await pre.evaluate(el=>{el.scrollTop=0;el.scrollLeft=0;});
 await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-code-layout-dark.png',fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-code-layout-light.png',fullPage:true});await page.evaluate(()=>window.setApiTestPalette('#536eb5'));await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-code-layout-custom.png',fullPage:true});
 await page.setViewportSize({width:600,height:700});await page.waitForTimeout(160);await page.screenshot({path:'/tmp/dssh-api-code-layout-narrow.png',fullPage:true});const narrow=await dialog.boundingBox();expect(narrow.x).toBeGreaterThanOrEqual(0);expect(narrow.x+narrow.width).toBeLessThanOrEqual(600);expect(narrow.y+narrow.height).toBeLessThanOrEqual(700);await expect(dialog.locator('.app-dialog__footer').getByRole('button',{name:'关闭',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

test('all API dropdowns escape the address toolbar and stay inside the viewport',async({page})=>{
 await enterWorkspace(page);for(const width of [1280,600]){await page.setViewportSize({width,height:720});for(const name of ['请求方法','当前环境']){const trigger=page.getByRole('button',{name,exact:true});await trigger.click();const list=page.getByRole('listbox',{name,exact:true});await expect(list).toBeVisible();const popup=list.locator('..');const rect=await popup.boundingBox();expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(width+1);expect(rect.y+rect.height).toBeLessThanOrEqual(720);const first=list.getByRole('option').first();await first.scrollIntoViewIfNeeded();expect(await first.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();}}
 await page.getByRole('button',{name:'请求方法',exact:true}).click();await page.getByRole('option',{name:'POST',exact:true}).click();await expect(page.getByRole('button',{name:'请求方法',exact:true})).toContainText('POST');
});

test('Collection and Folder settings fit every tab, table and editor across themes and widths',async({page})=>{
 await seedTree(page);for(const kind of ['Collection','Folder']){await treeMenu(page,kind==='Collection'?'订单服务':'资料','设置');const dialog=page.getByRole('dialog',{name:`${kind} 设置`,exact:true});for(const {width,height} of [{width:1280,height:760},{width:600,height:760},{width:380,height:760},{width:600,height:420},{width:380,height:420}]){await page.setViewportSize({width,height});for(const name of ['请求头','变量','Pre Script','Post Script','Tests','文档']){await dialog.getByRole('radio',{name,exact:true}).check();expect(await dialog.locator('.app-dialog__body').evaluate(el=>el.scrollWidth<=el.clientWidth+1),`${kind} ${name} ${width}`).toBeTruthy();const bounds=await dialog.boundingBox();expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.y+bounds.height).toBeLessThanOrEqual(height+1);const done=dialog.getByRole('button',{name:'完成',exact:true});await expect(done).toBeVisible();expect(await done.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();}
 await dialog.getByRole('radio',{name:'请求头',exact:true}).check();}
 await page.setViewportSize({width:1000,height:760});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(160);await page.screenshot({path:`/tmp/dssh-api-${kind}-settings-light.png`,fullPage:true});await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(160);await page.screenshot({path:`/tmp/dssh-api-${kind}-settings-dark.png`,fullPage:true});await page.setViewportSize({width:600,height:760});await page.screenshot({path:`/tmp/dssh-api-${kind}-settings-narrow.png`,fullPage:true});await dialog.getByRole('button',{name:'完成',exact:true}).click();}
});

async function assertTabArrows(page, label) {
 const group=page.getByRole('radiogroup',{name:label,exact:true});const root=group.locator('..');
 await group.scrollIntoViewIfNeeded();
 const layout=await root.evaluate(node=>{const scroller=node.querySelector('.api-tabs__scroller').getBoundingClientRect();const arrows=[...node.querySelectorAll(':scope > .api-tabs__scroll-arrow')].map(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,position:getComputedStyle(el).position,border:getComputedStyle(el).borderWidth};});const r=node.getBoundingClientRect();return {left:r.left,right:r.right,scrollLeft:scroller.left,scrollRight:scroller.right,arrows};});
 expect(layout.left).toBeGreaterThanOrEqual(0);expect(layout.right).toBeLessThanOrEqual(page.viewportSize().width+1);
 if(!layout.arrows.length)return;
 expect(layout.arrows).toHaveLength(2);expect(layout.arrows[0].right).toBeLessThanOrEqual(layout.scrollLeft+1);expect(layout.arrows[1].left).toBeGreaterThanOrEqual(layout.scrollRight-1);
 for(const arrow of layout.arrows){expect(arrow.position).toBe('static');expect(arrow.border).toBe('0px');}
 const right=root.locator(':scope > .api-tabs__scroll-arrow:not(.api-tabs__scroll-arrow--left)');const left=root.locator(':scope > .api-tabs__scroll-arrow--left');
 const selected=await group.locator('input:checked').getAttribute('aria-label');
 if(await right.isEnabled()) {const before=await group.evaluate(node=>node.scrollLeft);await right.click();await expect.poll(()=>group.evaluate(node=>node.scrollLeft)).toBeGreaterThan(before+1);}
 if(await left.isEnabled()){const before=await group.evaluate(node=>node.scrollLeft);await left.click();await expect.poll(()=>group.evaluate(node=>node.scrollLeft)).toBeLessThan(before-1);}
 expect(await group.locator('input:checked').getAttribute('aria-label')).toBe(selected);
}

test('double chevrons occupy opposite edges without covering tabs or resetting manual scroll',async({page})=>{
 await enterWorkspace(page);
 for(const theme of ['light','dark'])for(const width of [1280,600,380]){
  await page.setViewportSize({width,height:760});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
  await assertTabArrows(page,'请求编辑');await assertTabArrows(page,'响应视图');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.screenshot({path:`/tmp/dssh-api-chevron-${theme}-${width}.png`,animations:'disabled'});
 }
 await page.setViewportSize({width:380,height:760});const tabs=page.getByRole('radiogroup',{name:'请求编辑',exact:true});
 await tabs.getByRole('radio',{name:'网络',exact:true}).check();await expect(tabs.getByRole('radio',{name:'网络',exact:true})).toBeChecked();
 await assertTabArrows(page,'请求编辑');
});

async function inspectDropdown(page,scope,name){
 const trigger=scope.getByRole('button',{name,exact:true});await trigger.click();const list=page.getByRole('listbox',{name,exact:true});
 const popup=list.locator('..');await expect(popup).toBeVisible();
 const r=await popup.boundingBox();const viewport=page.viewportSize();expect(r.x).toBeGreaterThanOrEqual(0);expect(r.y).toBeGreaterThanOrEqual(0);expect(r.x+r.width).toBeLessThanOrEqual(viewport.width+1);expect(r.y+r.height).toBeLessThanOrEqual(viewport.height+1);
 const last=list.getByRole('option').last();await last.scrollIntoViewIfNeeded();expect(await last.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();
 if(name==='请求方法'||(name==='代码语言'&&await page.getByRole('dialog',{name:'生成请求代码',exact:true}).count())){const v=page.viewportSize();await page.screenshot({path:`/tmp/dssh-api-popup-${name==='请求方法'?'method':'language'}-${v.width}-${v.height}.png`,animations:'disabled'});}
 await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
}

test('narrow and short API windows expose every request dropdown and code dialog action',async({page})=>{
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/api');
 for(const size of [{width:380,height:760},{width:600,height:420}]){
  await page.setViewportSize(size);
  const url=page.getByRole('textbox',{name:'请求地址',exact:true});await expect.poll(async()=>(await url.boundingBox()).width).toBeGreaterThan(150);
  for(const name of ['请求方法','当前环境'])await inspectDropdown(page,page,name);
  for(const [tab,name]of [['请求体','请求体格式'],['认证','认证方式'],['代码','代码语言']]){await page.getByRole('radiogroup',{name:'请求编辑',exact:true}).getByRole('radio',{name:tab,exact:true}).check();await inspectDropdown(page,page,name);}
  await page.getByRole('radiogroup',{name:'响应视图',exact:true}).getByRole('radio',{name:'运行结果',exact:true}).check();await inspectDropdown(page,page,'运行报告格式');
  await page.getByRole('button',{name:'生成请求代码',exact:true}).click();const dialog=page.getByRole('dialog',{name:'生成请求代码',exact:true});await inspectDropdown(page,dialog,'代码语言');
  for(const name of ['复制','下载','关闭']){const button=dialog.locator('.app-dialog__footer').getByRole('button',{name,exact:true});await expect(button).toBeVisible();expect(await button.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();}
  expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBeTruthy();await page.screenshot({path:`/tmp/dssh-api-overlays-${size.width}-${size.height}.png`,animations:'disabled'});await dialog.locator('.app-dialog__footer').getByRole('button',{name:'关闭',exact:true}).click();
 }
});

async function assertCompactDialog(page,dialog){
 const r=await dialog.boundingBox();const v=page.viewportSize();expect(r.x).toBeGreaterThanOrEqual(0);expect(r.y).toBeGreaterThanOrEqual(0);expect(r.x+r.width).toBeLessThanOrEqual(v.width+1);expect(r.y+r.height).toBeLessThanOrEqual(v.height+1);
 expect(await dialog.locator('.app-dialog__body').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBeTruthy();
 for(const button of await dialog.locator('.app-dialog__footer button:not(:disabled)').all())expect(await button.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBeTruthy();
}

test('compact creation, information, generated-file and long-name confirmation dialogs remain readable',async({page})=>{
 await seedTree(page);await page.setViewportSize({width:380,height:420});
 await treeMenu(page,'订单服务','新建文件夹');let dialog=page.getByRole('dialog',{name:'新建文件夹',exact:true});await assertCompactDialog(page,dialog);await dialog.getByRole('textbox',{name:'节点名称',exact:true}).fill('窄窗口目录');await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await treeMenu(page,'资料','信息');dialog=page.getByRole('dialog',{name:'节点信息',exact:true});await assertCompactDialog(page,dialog);await dialog.getByRole('button',{name:'完成',exact:true}).click();
 await createCollectionFromToolbar(page,'空集合');const close=page.locator('.api-request-tab > .icon-button');while(await close.count())await close.first().click();const emptyCollection=page.getByRole('button',{name:'空集合',exact:true});await emptyCollection.focus();await emptyCollection.press('Shift+F10');const docsAction=page.getByRole('menuitem',{name:'生成文档',exact:true});await docsAction.focus();await expect(docsAction).toBeFocused();await docsAction.press('Enter');dialog=page.getByRole('dialog',{name:'生成的文件',exact:true});await assertCompactDialog(page,dialog);await dialog.locator('.app-dialog__footer').getByRole('button',{name:'关闭',exact:true}).click();
 await page.locator('.api-request-item').filter({hasText:'支付检查'}).click();await renameCurrentRequest(page,'VeryLongApiRequestName'.repeat(5));await requestAction(page,'删除请求');dialog=page.getByRole('dialog',{name:'删除请求',exact:true});await assertCompactDialog(page,dialog);await page.screenshot({path:'/tmp/dssh-api-confirmation-380-420.png',animations:'disabled'});await dialog.getByRole('button',{name:'取消',exact:true}).click();
});

test('header suggestions filter, select, accept custom values and persist',async({page})=>{
 await enterWorkspace(page);
 await page.getByRole('radio',{name:'请求头',exact:true}).check();
 const name=page.getByRole('combobox',{name:'请求头名称 1',exact:true});
 await name.fill('content-t');
 await expect(page.getByRole('option')).toHaveCount(1);
 await name.press('ArrowDown');await name.press('Enter');
 await expect(name).toHaveValue('Content-Type');
 const value=page.getByRole('combobox',{name:'请求头值 1',exact:true});
 await value.fill('json');await page.getByRole('option',{name:'application/json',exact:true}).click();
 await expect(value).toHaveValue('application/json');
 await name.fill('X-Custom-Header');await name.press('Escape');await value.fill('{{customValue}}');
 await expect(page.getByRole('listbox')).toHaveCount(0);
 await saveWorkspace(page);await reloadWorkspace(page);await page.getByRole('radio',{name:'请求头',exact:true}).check();
 await expect(name).toHaveValue('X-Custom-Header');await expect(value).toHaveValue('{{customValue}}');
 await expect(page.getByRole('button',{name:'取消请求',exact:true})).toHaveCount(0);
});

test('common header suggestions stay within narrow settings dialogs',async({page})=>{
 await seedTree(page);await page.setViewportSize({width:600,height:760});
 await treeMenu(page,'订单服务','设置');
 const dialog=page.getByRole('dialog');
 const name=dialog.getByRole('combobox',{name:'公共请求头名称 1',exact:true});
 await name.fill('accept');await page.getByRole('option',{name:'Accept 接受的响应格式',exact:true}).click();
 const value=dialog.getByRole('combobox',{name:'公共请求头值 1',exact:true});await value.click();
 await expect(page.getByRole('option',{name:'application/json',exact:true})).toBeVisible();
 for(const theme of ['dark','light']){
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
  await expect.poll(()=>page.getByRole('listbox').evaluate(el=>getComputedStyle(el).opacity)).toBe('1');const menu=await page.getByRole('listbox').boundingBox();expect(menu.x).toBeGreaterThanOrEqual(0);expect(menu.x+menu.width).toBeLessThanOrEqual(600);expect(menu.y+menu.height).toBeLessThanOrEqual(760);
  await page.screenshot({path:`/tmp/dssh-api-headers-${theme}.png`,animations:'disabled'});
 }
 await value.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(dialog).toBeVisible();
 await value.fill('xml');await value.press('ArrowDown');await value.press('Enter');await expect(value).toHaveValue('application/xml');
 await dialog.getByRole('button',{name:'完成',exact:true}).click();
 await treeMenu(page,'订单服务','设置');await expect(page.getByRole('combobox',{name:'公共请求头值 1',exact:true})).toHaveValue('application/xml');
});

for(const native of [false,true])test(`generated code copies the current language, reports failures and retries (native=${native})`,async({page})=>{
 await page.addInitScript(native=>{
  window.copiedCode=[];window.copyFailure=false;window.clipboardCalls=[];
  const write=async text=>{if(window.copyFailure)throw new Error('denied');window.copiedCode.push(text);};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{if(native)throw new Error('Native clipboard must use IPC');await write(text);}}});
  if(native){window.isTauri=true;window.__TAURI_INTERNALS__={invoke:async(command,args)=>{if(command==='plugin:clipboard-manager|write_text'){window.clipboardCalls.push(command);await write(args.text);}return null;}};}
 },native);
 await enterWorkspace(page);await page.getByRole('textbox',{name:'请求地址',exact:true}).fill('https://example.test/items?name=中文');
 await page.getByRole('button',{name:'生成请求代码',exact:true}).click();const dialog=page.getByRole('dialog',{name:'生成请求代码',exact:true});
 const curl=await dialog.getByLabel('请求代码',{exact:true}).textContent();await dialog.getByRole('button',{name:'复制',exact:true}).click();
 await expect(dialog.getByRole('button',{name:'已复制',exact:true})).toBeVisible();expect(await page.evaluate(()=>window.copiedCode)).toEqual([curl]);
 await dialog.getByRole('button',{name:'代码语言',exact:true}).click();await dialog.getByRole('option',{name:'Python · requests',exact:true}).click();
 const python=await dialog.getByLabel('请求代码',{exact:true}).textContent();expect(python).not.toBe(curl);
 await page.evaluate(()=>window.copyFailure=true);await dialog.getByRole('button',{name:'复制',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('复制失败');
 await page.evaluate(()=>window.copyFailure=false);await dialog.getByRole('button',{name:'复制',exact:true}).click();await expect(dialog.getByRole('button',{name:'已复制',exact:true})).toBeVisible();await expect(dialog.getByRole('alert')).toHaveCount(0);
 expect(await page.evaluate(()=>window.copiedCode)).toEqual([curl,python]);
 if(native)expect(await page.evaluate(()=>window.clipboardCalls)).toHaveLength(3);
});
