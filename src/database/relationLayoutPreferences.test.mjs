import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRelationGraphLayout,readRelationGraphLayout,relationLayoutStorageKey,writeRelationGraphLayout} from './relationLayoutPreferences.ts';

test('relation layout stores bounded geometry under a per-window/target key',()=>{
 const good={positions:{orders:{x:10,y:20}},scale:1.2,pan:{x:-3,y:4}};
 assert.deepEqual(parseRelationGraphLayout(good),good);
 let saved={};
 const storage={setItem(key,value){saved={key,value};}};
 writeRelationGraphLayout(storage,'main','profile-1','public','orders',good);
 assert.equal(saved.key,relationLayoutStorageKey('main','profile-1','public','orders'));
 assert.deepEqual(readRelationGraphLayout({getItem:()=>saved.value},'main','profile-1','public','orders'),good);
 assert.notEqual(relationLayoutStorageKey('main','profile-1','public','orders'),relationLayoutStorageKey('detached-1','profile-1','public','orders'));
});

test('relation layout rejects SQL, rows and impossible geometry',()=>{
 for(const field of ['sql','rows','selection','password'])assert.equal(parseRelationGraphLayout({positions:{},scale:1,pan:{x:0,y:0},[field]:'private'}),null);
 assert.equal(parseRelationGraphLayout({positions:{},scale:0,pan:{x:0,y:0}}),null);
 assert.equal(parseRelationGraphLayout({positions:{},scale:2.1,pan:{x:0,y:0}}),null);
 assert.equal(parseRelationGraphLayout(JSON.parse('{"positions":{"__proto__":{"x":0,"y":0}},"scale":1,"pan":{"x":0,"y":0}}')),null);
 assert.equal(parseRelationGraphLayout({positions:{t:{x:Infinity,y:0}},scale:1,pan:{x:0,y:0}}),null);
 assert.equal(parseRelationGraphLayout({positions:{},scale:1,pan:{x:0,y:0},extra:true}),null);
});

test('relation layout read failures never overwrite the graph or throw',()=>{
 for(const storage of [{getItem(){throw new Error('synthetic');}},{getItem:()=>'{bad'},{getItem:()=> 'x'.repeat(65537)}]){
  assert.equal(readRelationGraphLayout(storage,'main','profile-1','public','orders'),null);
 }
 assert.throws(()=>writeRelationGraphLayout({setItem(){throw new Error('synthetic');}},'main','profile-1','public','orders',{positions:{},scale:1,pan:{x:0,y:0}}),/当前视图仍保留/);
});
