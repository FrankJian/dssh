import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseResultStore,reserveDatabasePage,releaseDatabasePage} from "./resultStore.ts";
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

test('handoff roundtrip preserves exact packed values without query replay or old identity',()=>{
 const source=new DatabaseResultStore();source.begin(query,'SELECT exact;');source.ingest(columns(3));
 const body=batch(1,['9007199254740993','中🙂','']).body;body.batch.columns[2].nulls=[1];source.ingest(event(body));
 const snapshot=source.capture();const target=new DatabaseResultStore();target.restore(JSON.parse(JSON.stringify(snapshot)),source.submittedSql);
 assert.equal(target.identity,null);assert.equal(target.cell('1',0,0).value,'9007199254740993');assert.equal(target.cell('1',0,1).value,'中🙂');assert.equal(target.cell('1',0,2).isNull,true);assert.equal(target.submittedSql,'SELECT exact;');
 assert.equal(target.ingest(batch(2,['stale','',''])),false);
 assert.equal(snapshot.trimmed,false);source.dispose();target.dispose();
});
test('handoff trimming keeps a contiguous bounded tail and never changes source rows',()=>{
 const source=new DatabaseResultStore();source.begin(query);source.ingest(columns(40));
 for(let i=1;i<=12;i++)source.ingest(batch(i,Array(40).fill(String(i).padStart(100,'x')),40));
 const snapshot=source.capture();assert.ok(Buffer.byteLength(JSON.stringify(snapshot))<=1024*1024);assert.equal(snapshot.trimmed,true);
 const target=new DatabaseResultStore();target.restore(snapshot,null);const set=target.sets.get('1');assert.equal(set.rows,480);assert.ok(set.evictedThrough>0);assert.equal(target.cell('1',479,0).value,'12'.padStart(100,'x'));assert.equal(source.cell('1',0,0).value,'1'.padStart(100,'x'));
 const bad=structuredClone(snapshot);bad.sets[0].blocks[0].start++;assert.throws(()=>new DatabaseResultStore().restore(bad,null));source.dispose();target.dispose();
});

test('table pages share the query window budget and eviction never replays SQL',()=>{
 const store=new DatabaseResultStore();store.begin(query);store.ingest(columns(100));
 for(let i=1;i<=25;i++)store.ingest(batch(i,Array(100).fill('x'.repeat(100)),40));
 const keys=Array.from({length:4},()=>Symbol());const evicted=[];
 for(const key of keys)assert.equal(reserveDatabasePage(key,15*1024*1024,()=>evicted.push(key)),true);
 assert.ok(store.sets.get('1').evictedThrough>0);assert.equal(evicted.length,0);
 const latest=Symbol();assert.equal(reserveDatabasePage(latest,8*1024*1024,()=>evicted.push(latest)),true);assert.equal(evicted.length,1);assert.equal(evicted[0],keys[0]);
 assert.equal(reserveDatabasePage(Symbol(),16*1024*1024+1,()=>{}),false);keys.forEach(releaseDatabasePage);releaseDatabasePage(latest);store.dispose();
});
