import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blank, prepare, substitute, assertions, serialize, parseCollection } from './model.ts';
test('variables fail closed and query parameters preserve duplicate values',()=>{
 assert.throws(()=>substitute('{{missing}}',[]),/missing/);
 const r=blank();r.url='{{base}}?a=1';r.params=[{key:'a',value:'x & y',enabled:true},{key:'ignored',value:'1',enabled:false}];
 const p=prepare(r,[{key:'base',value:'https://example.com',enabled:true}]);
 assert.deepEqual(new URL(p.url).searchParams.getAll('a'),['1','x & y']);
 assert.throws(()=>prepare({...r,url:'file:///tmp/test'},[]));
 assert.throws(()=>prepare({...r,url:'https://user:secret@example.com'},[]));
});
test('JSON validation, auth conflicts and assertions',()=>{
 const r={...blank(),url:'https://example.com',bodyType:'json',body:'broken'};
 assert.throws(()=>prepare(r,[]));
 r.body='{}';assert.deepEqual(prepare(r,[]).headers,[['Content-Type','application/json']]);
 r.headers=[{key:'authorization',value:'a',enabled:true}];assert.throws(()=>prepare(r,[],'Bearer b'));
 assert.deepEqual(assertions({...r,expectedStatus:'201',contains:'ok'},{status:201,body:'ok'}).map(c=>c.passed),[true,true]);
});
test('collection roundtrip regenerates IDs and rejects malformed imports',()=>{
 const r=blank();const restored=parseCollection(serialize([r]));assert.notEqual(restored[0].id,r.id);assert.equal(restored[0].name,r.name);
 assert.throws(()=>parseCollection('{"version":2,"requests":[]}'));
 assert.throws(()=>parseCollection(JSON.stringify({version:1,requests:[{...r,headers:[{}]}]})));
});

test('parameter and header descriptions survive serialization without entering wire data',()=>{
 const request={...blank(),url:'https://example.test',params:[{key:'q',value:'sample',enabled:true,description:'搜索关键词'}],headers:[{key:'Accept',value:'application/json',enabled:true,description:'响应格式'}]};
 const restored=parseCollection(serialize([request]))[0];assert.equal(restored.params[0].description,'搜索关键词');assert.equal(restored.headers[0].description,'响应格式');
 const wire=prepare(restored,[]);assert.equal(wire.url,'https://example.test/?q=sample');assert.deepEqual(wire.headers,[['Accept','application/json']]);
});
