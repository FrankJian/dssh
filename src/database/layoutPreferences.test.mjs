import assert from 'node:assert/strict';import test from 'node:test';
import {emptyDatabaseLayout,parseDatabaseLayout,readDatabaseLayout,writeDatabaseLayout,rememberDatabaseEditorRatio,databaseEditorRatio,databaseLayoutStorageKey} from './layoutPreferences.ts';
test('database layout is a strict allowlist that cannot persist SQL, results, sessions or grants',()=>{
 const good={version:1,editorRatios:{'profile-1':.6}};assert.deepEqual(parseDatabaseLayout(good),good);
 for(const field of ['sql','draft','results','password','sessionId','productionUnlocked'])assert.equal(parseDatabaseLayout({...good,[field]:'synthetic-private'}),null);
 for(const editorRatios of [{profile:.1},{profile:1},{profile:NaN},JSON.parse('{"__proto__":0.5}'),{profile:'SELECT 1'}])assert.equal(parseDatabaseLayout({...good,editorRatios}),null);
 assert.equal(databaseEditorRatio(emptyDatabaseLayout(),'constructor'),.45);
 let json='';writeDatabaseLayout({setItem(key,value){assert.equal(key,'dssh.database.layout.v1.main');json=value;}},'main',good);assert.deepEqual(Object.keys(JSON.parse(json)),['version','editorRatios']);
 assert.throws(()=>writeDatabaseLayout({setItem(){throw new Error('synthetic');}},'main',good),/当前布局与 SQL 仍保留/);
});
test('layout reads survive storage errors and malformed data without overwriting it',()=>{
 const errors=[{getItem(){throw new Error('synthetic');}},{getItem:()=>'{bad'},{getItem:()=>JSON.stringify({version:99})},{getItem:()=> 'x'.repeat(65537)}];
 for(const storage of errors){const restored=readDatabaseLayout(storage,'main');assert.deepEqual(restored.layout,emptyDatabaseLayout());assert.ok(restored.error);}
 assert.deepEqual(readDatabaseLayout({getItem:()=>null},'main'),{layout:emptyDatabaseLayout(),error:''});
 assert.notEqual(databaseLayoutStorageKey('main'),databaseLayoutStorageKey('detached-synthetic'));
});
test('editor layouts remain bounded and scoped by profile without storing draft content',()=>{
 let layout=emptyDatabaseLayout();for(let i=0;i<300;i++)layout=rememberDatabaseEditorRatio(layout,`profile-${i}`,i%2?.2:.75);assert.equal(Object.keys(layout.editorRatios).length,256);assert.equal(databaseEditorRatio(layout,'profile-0'),.45);assert.equal(databaseEditorRatio(layout,'profile-299'),.2);
 assert.throws(()=>rememberDatabaseEditorRatio(layout,'__proto__',.5));assert.throws(()=>rememberDatabaseEditorRatio(layout,'profile',Infinity));
});


test("legacy layout loses only its removed organizing field",()=>{assert.deepEqual(parseDatabaseLayout({version:1,spaceId:"old-space",editorRatios:{"profile-1":.6}}),{version:1,editorRatios:{"profile-1":.6}});});
