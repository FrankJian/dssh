import assert from 'node:assert/strict';import test from 'node:test';
import {exportLoadedRows,EXPORT_CHUNK_CHARS} from './exportRunner.ts';
const cell=value=>({value,isNull:false,truncated:false,binary:false});
test('loaded export streams chunks and never includes an evicted or missing row',async()=>{
 const appended=[];let committed=null;let cancelled=null;
 const source={columns:[{name:'id'},{name:'name'}],rows:20000,evictedThrough:0};
 const result=await exportLoadedRows({source,format:'csv',path:'/tmp/out.csv',overwrite:false,cell:(row,column)=>cell(`${row}:${column}`),
  begin:async()=> 'export-1',append:async(id,data)=>{appended.push(data);return appended.reduce((sum,value)=>sum+value.length,0);},
  commit:async id=>{committed=id;},cancel:async id=>{cancelled=id;}});
 assert.equal(committed,'export-1');assert.equal(cancelled,null);assert.equal(result.rows,20000);
 assert.ok(appended.every(chunk=>chunk.length<=EXPORT_CHUNK_CHARS+4096));
 assert.ok(appended.join('').length>EXPORT_CHUNK_CHARS);
 assert.equal(appended.join('').split('\r\n').filter(Boolean)[0],'id,name');
 assert.equal(appended.join('').split('\r\n').filter(Boolean).at(-1),'19999:0,19999:1');
});
test('evicted range fails before opening a destination and mid-write cancellation cleans up',async()=>{
 let begun=false,cancelled=null;
 await assert.rejects(exportLoadedRows({source:{columns:[{name:'id'}],rows:10,evictedThrough:2},format:'csv',path:'/tmp/out.csv',overwrite:true,cell:()=>cell('1'),
  begin:async()=>{begun=true;return 'export-2';},append:async()=>0,commit:async()=>{},cancel:async()=>{}}),/淘汰/);
 assert.equal(begun,false);
 const controller=new AbortController();
 await assert.rejects(exportLoadedRows({source:{columns:[{name:'id'}],rows:10,evictedThrough:0},format:'jsonl',path:'/tmp/out.jsonl',overwrite:true,cell:()=>cell('1'),signal:controller.signal,
  begin:async()=> 'export-3',append:async(id,data)=>{controller.abort();return data.length;},commit:async()=>{},cancel:async id=>{cancelled=id;}}),/取消/);
 assert.equal(cancelled,'export-3');
});
