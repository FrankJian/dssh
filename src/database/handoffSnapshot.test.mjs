import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDatabasePaneSnapshot} from './handoffSnapshot.ts';
const snapshot=()=>({version:1,sql:'SELECT unsaved;',submittedSql:null,results:{sets:[],messages:[],terminal:null,trimmed:false},layout:{ratio:.45,setId:'',resultView:'results',line:3,column:2,scrollTop:60,scrollLeft:20}});
test('handoff envelope preserves draft and layout while rejecting incompatible or unbounded state',()=>{
 const state=snapshot();assert.deepEqual(parseDatabasePaneSnapshot(JSON.stringify(state)),state);
 for(const mutate of [value=>value.version=2,value=>value.sql='中'.repeat(700000),value=>value.layout.ratio=.99,value=>value.layout.scrollTop=-1,value=>value.results.terminal={kind:'queued'},value=>value.results.messages=[{kind:'grant',statement:0}]]){
  const invalid=snapshot();mutate(invalid);assert.throws(()=>parseDatabasePaneSnapshot(JSON.stringify(invalid)));
 }
});
