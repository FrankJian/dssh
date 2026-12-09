import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseResultStore} from "./resultStore.ts";
const query={queryId:"q",sessionId:"s",sessionGeneration:"g",subscriptionGeneration:"v",ownerWindow:"main"};
const event=body=>({query,body});
const columns=(count=1)=>event({kind:"columns",resultSetId:"1",columns:Array.from({length:count},(_,i)=>({name:`col${i}`,typeName:"text",nullable:null,origin:null}))});
const packed=(value,rows=1)=>({valueKind:"text",data:Buffer.from(value.repeat(rows)).toString("base64"),ends:Array.from({length:rows},(_,i)=>Buffer.byteLength(value)*(i+1)),nulls:Array(Math.ceil(rows/8)).fill(0),truncated:Array(Math.ceil(rows/8)).fill(0)});
const batch=(sequence,values,rows=1)=>event({kind:"batch",resultSetId:"1",sequence:String(sequence),batch:{rowCount:rows,columns:values.map(v=>packed(v,rows))}});
test("packed indexes preserve exact values, NULL/empty, unicode and binary",()=>{
 const store=new DatabaseResultStore();store.begin(query);store.ingest(columns(4));
 const body=batch(1,["9007199254740993","","中🙂",""]).body;
 body.batch.columns[1].nulls=[1];body.batch.columns[3]={...packed(""),valueKind:"binary",data:"AP8=",ends:[2]};
 store.ingest(event(body));
 assert.equal(store.cell("1",0,0).value,"9007199254740993");assert.equal(store.cell("1",0,1).isNull,true);
 assert.equal(store.cell("1",0,2).value,"中🙂");assert.equal(store.cell("1",0,3).value,"00ff");
 store.dispose();
});
test("old identities, future sequences, malformed offsets and split unicode cannot be ACKed",()=>{
 const store=new DatabaseResultStore();store.begin(query);store.ingest(columns());
 assert.equal(store.ingest({...batch(1,["a"]),query:{...query,subscriptionGeneration:"old"}}),false);
 assert.throws(()=>store.ingest(batch(2,["a"])));
 const malformed=batch(1,["中"],2);malformed.body.batch.columns[0].ends=[1,6];
 assert.throws(()=>store.ingest(malformed));assert.equal(store.sets.get("1").rows,0);
 store.ingest(batch(1,["a"]));assert.throws(()=>store.ingest(batch(1,["b"])));
 store.dispose();
});
test("per-tag cache evicts whole blocks, retains logical indexes and never re-fetches",()=>{
 const store=new DatabaseResultStore();store.begin(query);store.ingest(columns(100));
 for(let i=1;i<=50;i++)store.ingest(batch(i,Array(100).fill("x".repeat(100)),40));
 assert.ok(store.bytes<=16*1024*1024);const set=store.sets.get("1");assert.equal(set.rows,2000);assert.ok(set.evictedThrough>0);
 assert.equal(store.cell("1",0,0),null);assert.equal(store.cell("1",1999,99).value,"x".repeat(100));
 store.dispose();
});
test("window LRU caps aggregate packed caches across tags",()=>{
 const all=Array.from({length:6},()=>{const store=new DatabaseResultStore();store.begin(query);store.ingest(columns(100));return store;});
 for(const store of all)for(let i=1;i<=40;i++)store.ingest(batch(i,Array(100).fill("x".repeat(100)),40));
 assert.ok(all.reduce((n,s)=>n+s.bytes,0)<=64*1024*1024);assert.ok(all[0].sets.get("1").evictedThrough>0);
 all.forEach(store=>store.dispose());
});
test('bounded ordered messages share metadata budget and the first terminal is final',()=>{
 const store=new DatabaseResultStore();store.begin(query);store.ingest(event({kind:'queued'}));assert.equal(store.phase,'queued');store.ingest(event({kind:'started'}));assert.equal(store.phase,'running');
 store.ingest(event({kind:'message',statementIndex:0,message:'<script>plain text</script>'}));store.ingest(event({kind:'affected',statementIndex:0,rowsAffected:'9007199254740993'}));assert.equal(store.messages[1].rows,'9007199254740993');
 assert.throws(()=>store.ingest(event({kind:'message',statementIndex:0,message:'x'.repeat(16*1024+1)})));
 const finished={kind:'finished',outcome:'cancelled',rowsRead:'0',elapsedMicros:'1',truncation:null,transactionState:'idle',failure:null};store.ingest(event(finished));assert.equal(store.ingest(event({...finished,outcome:'done'})),false);assert.equal(store.ingest(event({kind:'message',statementIndex:0,message:'late'})),false);assert.equal(store.terminal.outcome,'cancelled');
 const next={...query,queryId:'next'};store.begin(next);assert.equal(store.messages.length,0);assert.equal(store.ingest(event({kind:'message',statementIndex:0,message:'stale'})),false);store.dispose();
});
