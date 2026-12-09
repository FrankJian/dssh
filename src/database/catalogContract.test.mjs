import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {parseDatabaseCatalogPage} from './catalogContract.ts';
const fixture=JSON.parse(readFileSync(new URL('../../tests/fixtures/database-catalog.json',import.meta.url),'utf8'));
test('catalog golden preserves scope, exact composite key order and explicit states',()=>{
 const page=parseDatabaseCatalogPage(fixture.page);assert.equal(page.cacheVersion,'42');assert.deepEqual(page.rows.map(row=>[row[1].text,row[2].text,row[5].text]),[['1','a','a'],['2','b','b']]);
 for(const status of ['complete','truncated','permissionRequired','unsupported','unavailable']){assert.equal(parseDatabaseCatalogPage({...page,status}).status,status);}
 assert.deepEqual(parseDatabaseCatalogPage({...page,columns:['name'],rows:[[{text:null,truncated:false}],[{text:'',truncated:false}],[{text:'中🙂',truncated:true}]]}).rows.map(r=>r[0].text),[null,'','中🙂']);
});
test('catalog contract rejects unknown secret/SQL fields, over-budget pages and malformed cells',()=>{
 for(const extra of [{sql:'synthetic'},{password:'synthetic'},{sessionGeneration:'stale'}])assert.throws(()=>parseDatabaseCatalogPage({...fixture.page,...extra}));
 for(const patch of [{cacheVersion:42},{visibleOnly:false},{rows:Array(201).fill(fixture.page.rows[0])},{rows:[[{text:'x',truncated:false,secret:'synthetic'}]]},{rows:[fixture.page.rows[0].slice(0,2)]},{status:'missing'},{next:'中'.repeat(400)}])assert.throws(()=>parseDatabaseCatalogPage({...fixture.page,...patch}));
 const columns=Array(32).fill('col');const rows=Array.from({length:200},()=>columns.map(()=>({text:'x'.repeat(4096),truncated:false})));assert.throws(()=>parseDatabaseCatalogPage({...fixture.page,columns,rows}));
});
