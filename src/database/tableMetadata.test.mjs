import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTableColumns} from './tableMetadata.ts';
const page=(start,count,next,version='1')=>({cacheVersion:version,status:next?'truncated':'complete',columns:['name'],rows:Array.from({length:count},(_,index)=>[{text:`column_${start+index}`,truncated:false}]),next,visibleOnly:true,note:null});
test('table metadata follows catalog pages until all 512 supported columns are visible',async()=>{
 const calls=[];
 const result=await loadTableColumns(async after=>{calls.push(after);return after===null?page(0,200,'200'):after==='200'?page(200,200,'400'):page(400,112,null);});
 assert.deepEqual(calls,[null,'200','400']);
 assert.equal(result.status,'complete');assert.equal(result.rows.length,512);
 assert.equal(result.rows[511][0].text,'column_511');
});
test('table metadata bounds work and rejects repeating cursors or changed versions',async()=>{
 const capped=await loadTableColumns(async after=>after===null?page(0,200,'200'):after==='200'?page(200,200,'400'):page(400,200,'600'));
 assert.equal(capped.rows.length,512);assert.equal(capped.status,'truncated');
 await assert.rejects(loadTableColumns(async()=>page(0,1,'same')),/游标重复/);
 await assert.rejects(loadTableColumns(async after=>after===null?page(0,1,'next'):page(1,1,null,'2')),/发生变化/);
});
