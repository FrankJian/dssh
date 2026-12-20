import {test} from 'node:test';
import assert from 'node:assert/strict';
import {blank} from './model.ts';
import {scope,migrate,readDocument,serializeDocument} from './workspaceDocument.ts';
import {folderPaths,renameNode,cloneNode} from './scopeTree.ts';
const setup=()=>{const c={...scope('服务'),folders:[{...scope('用户/资料'),preScript:'req.setHeader("X-Parent","yes")'},scope('用户/资料/头像'),scope('用户组')]};const requests=['用户/资料','用户/资料/头像','用户组'].map(folder=>({...blank(),collection:c.name,folder}));return {c,requests};};
test('implicit tree parents and subtree rename preserve identity, descendants and siblings',()=>{
 const {c,requests}=setup();assert.deepEqual(folderPaths(c),['用户','用户/资料','用户/资料/头像','用户组']);
 const result=renameNode([c],requests,c.id,'用户','账户');assert.equal(result.requests[0].folder,'账户/资料');assert.equal(result.requests[1].folder,'账户/资料/头像');assert.equal(result.requests[2].folder,'用户组');assert.equal(result.requests[0].id,requests[0].id);assert.equal(result.collections[0].folders[0].preScript,c.folders[0].preScript);
 assert.throws(()=>renameNode([c],requests,c.id,'用户','用户组'),/存在/);assert.throws(()=>renameNode([c],requests,c.id,'用户','../bad'),/名称/);
});
test('clone materializes implicit root, regenerates identities and isolates nested configuration',()=>{
 const {c,requests}=setup();const result=cloneNode([c],requests,c.id,'用户');const cloned=result.requests.slice(requests.length);assert.equal(cloned.length,2);assert.equal(cloned[0].folder,'用户 副本/资料');assert.notEqual(cloned[0].id,requests[0].id);assert.ok(result.collections[0].folders.some(f=>f.name==='用户 副本'));
 result.collections[0].folders.find(f=>f.name==='用户 副本/资料').preScript='changed';assert.notEqual(c.folders[0].preScript,'changed');
 const collection=cloneNode([c],requests,c.id,'');assert.equal(collection.collections[1].name,'服务 副本');assert.equal(collection.requests.at(-1).collection,'服务 副本');
});
test('v3 environment migration preserves explicitly saved public values and redacts every secret',()=>{
 const document=migrate([blank()]);document.environments[0].values=[{key:'base',value:'https://example.test',enabled:true,description:'服务地址'},{key:'token',value:'fixture-sensitive-value',enabled:true,secret:true}];
 const old=readDocument(JSON.stringify(document));assert.equal(old.environments[0].persistValues,false);assert.ok(!serializeDocument(old).includes('https://example.test'));
 old.environments[0].persistValues=true;const text=serializeDocument(old);assert.ok(!text.includes('fixture-sensitive-value'));assert.ok(text.includes('https://example.test'));
 const restored=readDocument(text);assert.equal(restored.version,3);assert.equal(restored.environments[0].values[1].secret,true);assert.equal(restored.environments[0].values[1].value,'');assert.equal(restored.environments[0].values[0].description,'服务地址');
});
test('malformed folder paths cannot create recursive or ambiguous tree entries',()=>{
 const document=migrate([blank()]);for(const name of ['', 'a//b','a/../b','a/','a\\b']){document.collections[0].folders=[scope(name)];assert.throws(()=>readDocument(JSON.stringify(document)),/路径/);}
});

test('v3 preserves intentionally empty collections while legacy empty workspaces keep their migration',()=>{
 const document=migrate([blank()]);document.requests=[];
 const restored=readDocument(serializeDocument(document));assert.equal(restored.requests.length,0);assert.equal(restored.collections.length,1);
 assert.equal(readDocument(JSON.stringify({...document,version:2})).requests.length,1);
});
