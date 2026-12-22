import test from 'node:test';import assert from 'node:assert/strict';
import {parseDatabaseBrowsePage,parseDatabaseBrowseRequest} from './browseContract.ts';
const target={sessionId:'session-synthetic',sessionGeneration:'9007199254740993'};
const request={target,schema:'main',table:'orders',columns:['id','name'],filters:[],sorts:[{column:'id',direction:'asc',nulls:'last'}],after:null,offset:0,limit:100,count:false};
const page={mode:'offset',offset:0,columns:['id','name'],rows:[[{text:'1',truncated:false},{text:null,truncated:false}],[{text:'',truncated:false},{text:'中🙂',truncated:true}]],hasMore:false,next:['2',null],count:null,live:true,note:null};
test('browse contracts preserve composite cursors, NULL and exact strings',()=>{
 const parsed=parseDatabaseBrowsePage(page);assert.deepEqual(parsed.next,['2',null]);
 assert.deepEqual(parsed.rows.map(row=>row.map(cell=>cell.text)),[['1',null],['','中🙂']]);
 assert.equal(parsed.rows[1][1].truncated,true);
 assert.equal(parseDatabaseBrowseRequest(request).limit,100);
 assert.equal(parseDatabaseBrowsePage({...page,mode:'keyset',count:'9007199254740993'}).count,'9007199254740993');
 // The cursor length follows the sort list, not the selected columns: a
 // single-column projection still pages by a composite (or different) key.
 assert.deepEqual(parseDatabaseBrowsePage({...page,columns:['id'],rows:[[{text:'1',truncated:false}]],next:['2']}).next,['2']);
 assert.throws(()=>parseDatabaseBrowsePage({...page,next:[]}));
 assert.throws(()=>parseDatabaseBrowsePage({...page,next:Array(9).fill(null)}));
});
test('browse contracts reject injected SQL, stale owners, over-budget pages and deep offsets',()=>{
 for(const extra of [{sql:'SELECT 1'},{password:'synthetic'},{ownerWindow:'other'}])assert.throws(()=>parseDatabaseBrowseRequest({...request,...extra}));
 for(const patch of [{after:[]},{offset:10001},{limit:0},{limit:501},{columns:['id','id']},{sorts:[],after:['1']},{countOnly:true,count:false},{countOnly:true,after:['1']},{filters:[{column:'id',op:'isNull',value:'x'}]},{filters:[{column:'id',op:'contains',value:null}]}])assert.throws(()=>parseDatabaseBrowseRequest({...request,...patch}));
 assert.deepEqual(parseDatabaseBrowseRequest({...request,sorts:[],after:null}).sorts,[]);
 assert.equal(parseDatabaseBrowseRequest({...request,sorts:[],after:null,offset:0,count:true,countOnly:true}).countOnly,true);
 for(const patch of [{mode:'missing'},{hasMore:'yes'},{rows:[[{text:'x',truncated:false}]]},{rows:[[{text:'x',truncated:false},{text:'y',truncated:false,secret:'synthetic'}]]},{count:'-1'},{live:false},{next:['x'],rows:[[{text:'1',truncated:false}]]},{rows:Array(501).fill(page.rows[0])}])assert.throws(()=>parseDatabaseBrowsePage({...page,...patch}));
 assert.throws(()=>parseDatabaseBrowsePage({...page,columns:['id'],rows:[[{text:'x'.repeat(4097),truncated:false}]]}));
});

test('browse execution output preserves bound parameters without interpolating values',()=>{
 const statements=[{sql:'SELECT * FROM "orders" WHERE name = $1 LIMIT 501',parameters:["x');DROP TABLE orders;--"]}];
 assert.deepEqual(parseDatabaseBrowsePage({...page,statements}).statements,statements);
 for(const invalid of [[{sql:'x',parameters:['x'.repeat(4097)]}],Array(3).fill(statements[0]),[{sql:'x',parameters:[],ownerWindow:'other'}]])assert.throws(()=>parseDatabaseBrowsePage({...page,statements:invalid}));
});
