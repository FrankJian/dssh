import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runScript} from './scripts.ts';
import {generateCode, queryJson} from './codegen.ts';
import {migrate,readDocument,scope} from './workspaceDocument.ts';
import {blank} from './model.ts';
const req={method:'POST',url:'https://example.com/a',headers:[],body:'{}'};
test('scripts mutate request, extract response variables, record tests and isolate host',async()=>{
 const result=await runScript(`req.setHeader('X-Test','1'); req.setBody({ok:true}); bru.setVar('token',res.body.token); test('status',()=>expect(res.status).to.equal(200)); test('fails',()=>expect(1).to.equal(2)); test('isolated',()=>{expect(typeof window).to.equal('undefined');expect(typeof fetch).to.equal('undefined');expect(typeof process).to.equal('undefined')});console.log('done');`,req,{}, {},{status:200,body:'{"token":"fixture-value"}',headers:[],elapsedMs:1,size:1});
 assert.deepEqual(result.request.headers,[['X-Test','1']]);assert.equal(result.variables.token,'fixture-value');assert.equal(result.request.body,'{"ok":true}');assert.deepEqual(result.checks.map(t=>t.passed),[true,false,true]);assert.deepEqual(result.logs,['done']);
});
test('script loops are interrupted and skip is explicit',async()=>{
 await assert.rejects(runScript('while(true){}',req,{},{}),/脚本执行失败/);
 const result=await runScript('bru.runner.skipRequest()',req,{},{});assert.equal(result.skipped,true);
});
test('code generators escape shell and language literals; JSON query is bounded to own properties',()=>{
 const value={...req,body:"a'b\n"};assert.match(generateCode(value,'curl'),/'\\''/);assert.match(generateCode(value,'python'),/allow_redirects=False/);assert.match(generateCode(value,'go'),/CheckRedirect/);
 assert.equal(queryJson('{"data":[{"id":3}]}','$.data[0].id'),'3');assert.throws(()=>queryJson('{}','constructor'));
});
test('v2 workspace preserves scopes and request scripts while v1 migrates',()=>{
 const r={...blank(),preScript:'req.setHeader("a","b")'};const doc=migrate([r]);doc.collections[0].folders.push(scope('child'));
 const result=readDocument(JSON.stringify(doc));assert.equal(result.requests[0].preScript,r.preScript);assert.equal(result.collections[0].folders[0].name,'child');
 assert.equal(readDocument(JSON.stringify({version:1,requests:[r]})).version,2);
});

test('official Bruno parser preserves pre/post/test scripts on roundtrip',async()=>{
 const {importBru,exportBru,importFile}=await import('./importers.ts');
 const request={...blank(),url:'https://example.com',method:'POST',bodyType:'json',body:'{"a":1}',preScript:'req.setHeader("X-Test","yes");',postScript:'bru.setVar("a",1);',tests:'test("ok",()=>expect(1).to.equal(1));'};
 const restored=importBru(exportBru(request));assert.equal(restored.method,'POST');assert.equal(restored.url,request.url);assert.equal(JSON.parse(restored.body).a,1);assert.match(restored.preScript,/setHeader/);assert.match(restored.postScript,/setVar/);assert.match(restored.tests,/expect/);
 assert.throws(()=>importFile(JSON.stringify({info:{schema:'postman',name:'Unsupported'},item:[]}),'collection.json'),/格式|支持/);
});

test('OpenAPI resolves local refs, parameter overrides and JSON examples',async()=>{
 const {importFile}=await import('./importers.ts');const {exportOpenApi}=await import('./openapi.ts');
 const source={openapi:'3.0.3',info:{title:'Sample'},servers:[{url:'https://example.com'}],components:{parameters:{id:{name:'id',in:'path',required:true,schema:{type:'string'},example:'demo'}}},paths:{'/items/{id}':{parameters:[{$ref:'#/components/parameters/id'}],post:{summary:'Create',parameters:[{name:'limit',in:'query',required:true,example:2,schema:{type:'integer'}}],requestBody:{content:{'application/json':{example:{name:'duo'}}}},responses:{'200':{description:'ok'}}}}}};
 const doc=importFile(JSON.stringify(source),'openapi.json');assert.equal(doc.requests[0].url,'https://example.com/items/demo');assert.equal(doc.requests[0].params[0].value,'2');assert.deepEqual(JSON.parse(doc.requests[0].body),{name:'duo'});
 assert.equal(JSON.parse(exportOpenApi(doc)).openapi,'3.0.3');
 source.paths['/items/{id}'].parameters=[{$ref:'https://example.com/external.json'}];assert.throws(()=>importFile(JSON.stringify(source),'openapi.json'),/引用/);
});
test('Bruno directories preserve public scope and environments redact values',async()=>{
 const {exportBrunoFolder,importBrunoFolder}=await import('./brunoCollection.ts');const {scope}=await import('./workspaceDocument.ts');
 const request={...blank(),url:'{{baseUrl}}/items',folder:'nested/items',preScript:'req.setHeader("X-Test","yes")'};
 const doc=migrate([request]);doc.collections[0].variables=[{key:'baseUrl',value:'https://example.com',enabled:true}];doc.collections[0].folders=[scope('nested/items')];doc.environments[0].values=[{key:'memoryOnly',value:'fixture-value',enabled:true}];
 const files=exportBrunoFolder(doc,request.collection);assert.ok(!files.map(f=>f.text).join('').includes('fixture-value'));
 const restored=importBrunoFolder(files);assert.equal(restored.requests[0].folder,'nested/items');assert.equal(restored.collections[0].variables[0].value,'https://example.com');assert.match(restored.requests[0].preScript,/setHeader/);
 assert.throws(()=>exportBrunoFolder({...doc,collections:[{...doc.collections[0],folders:[scope('../escape')]}]},request.collection),/路径/);
});

test('async scripts and HTTP chains settle before results, and async failures stay failures',async()=>{
 const result=await runScript(`const response=await bru.sendRequest({method:'GET',url:'https://example.com/token'});bru.setVar('id',response.body.id);test('awaited',async()=>{await Promise.resolve();expect(bru.getVar('id')).to.equal(7);});test('async failed',async()=>{await Promise.resolve();expect(1).to.equal(2);});`,req,{}, {},undefined,{sendRequest:async request=>{assert.equal(request.url,'https://example.com/token');await new Promise(resolve=>setTimeout(resolve,10));return {status:200,body:'{"id":7}',headers:[],elapsedMs:1,size:8};}});
 assert.equal(result.variables.id,7);assert.deepEqual(result.checks.map(c=>c.passed),[true,false]);
 await assert.rejects(runScript(`await bru.sendRequest({url:'https://example.com'})`,req,{}, {},undefined,{sendRequest:async()=>{throw new Error('private detail');}}),/Script HTTP request failed/);
});

test('cancellation during an asynchronous HTTP hook safely releases the sandbox',async()=>{
 let cancelled=false;let aborts=0;const timer=setTimeout(()=>{cancelled=true;},20);
 await assert.rejects(runScript('await bru.sendRequest({url:"https://example.com"});',req,{}, {},undefined,{cancelled:()=>cancelled,abort:()=>{aborts++;},sendRequest:async()=>{await new Promise(resolve=>setTimeout(resolve,60));return {status:200,body:'{}',headers:[],elapsedMs:1,size:2};}}),/取消/);
 clearTimeout(timer);assert.equal(aborts,1);await new Promise(resolve=>setTimeout(resolve,80));
});

test('data-driven runs parse quoted CSV and reports escape untrusted request names',async()=>{
 const {parseRunData,runReport}=await import('./runner.ts');
 assert.deepEqual(parseRunData('id,name\r\n1,"hello, duo"\r\n2,"line\nnext"','data.csv'),[{id:'1',name:'hello, duo'},{id:'2',name:'line\nnext'}]);
 assert.throws(()=>parseRunData('id,id\n1,2','data.csv'),/字段名/);assert.throws(()=>parseRunData('[1]'),/对象数组/);
 const results=[{name:'<script>fixture</script>',status:'failed "example"',passed:false,iteration:1}];
 assert.ok(!runReport(results,'html').includes('<script>fixture'));assert.match(runReport(results,'junit'),/failures="1"/);assert.equal(JSON.parse(runReport(results,'json')).total,1);
});

test('Duo script APIs share legacy state, manage environment and support async HTTP and skip',async()=>{
 const response={status:200,body:'{"token":"sample-token"}',headers:[],elapsedMs:1,size:24};
 const result=await runScript(`
 duo.setVar('token',res.body.token);
 test('shared variables',()=>expect(bru.getVar('token')).to.equal(duo.getVar('token')));
 duo.setEnvVar('base','https://example.test');
 test('environment',()=>expect(duo.hasEnvVar('base')).to.equal(true));
 duo.setVar('discard',1);duo.deleteVar('discard');
 duo.setEnvVar('discard',1);duo.deleteEnvVar('discard');
 test('removed',()=>{expect(duo.hasVar('discard')).to.equal(false);expect(duo.hasEnvVar('discard')).to.equal(false)});
 const chained=await duo.sendRequest({url:'https://example.test/bootstrap'});
 req.setHeader('X-Chained',chained.body.value);
 `,req,{}, {},response,{sendRequest:async()=>({...response,body:'{"value":"ready"}'})});
 assert.equal(result.variables.token,'sample-token');assert.equal(result.environment.base,'https://example.test');assert.ok(result.checks.every(c=>c.passed));assert.deepEqual(result.request.headers,[['X-Chained','ready']]);
 const skipped=await runScript('duo.runner.skipRequest()',req,{},{});assert.equal(skipped.skipped,true);
});

test('JSON paths trim whitespace, support bracket keys and preserve falsy values',()=>{
 const body=JSON.stringify({data:{items:[{id:0,enabled:false,value:null,'a.b':'正文'}]}});
 assert.deepEqual(JSON.parse(queryJson(body,' $.data ')),JSON.parse(body).data);
 assert.equal(queryJson(body,`$["data"].items[0]['a.b']`),'"正文"');
 assert.equal(queryJson(body,'$.data.items[0].id'),'0');
 assert.equal(queryJson(body,'$.data.items[0].enabled'),'false');
 assert.equal(queryJson(body,'$.data.items[0].value'),'null');
 assert.equal(queryJson('[1,2]','$[0]'),'1');
 assert.throws(()=>queryJson('<html>error</html>','$.data'),/响应正文不是有效 JSON/);
 assert.throws(()=>queryJson(body,'$.missing'),/路径不存在/);
 assert.throws(()=>queryJson(body,'$.data['),/路径格式无效/);
 assert.throws(()=>queryJson(body,'$.data.items[0].__proto__'),/路径不存在/);
});
