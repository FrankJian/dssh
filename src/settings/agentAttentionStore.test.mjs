import { test } from 'node:test';
import assert from 'node:assert/strict';
const values=new Map();
globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
const handlers=new Map();globalThis.window={addEventListener:(name,fn)=>handlers.set(name,fn)};
const { normalizeAgentAttentionPreferences, getAgentAttentionPreferences, setAgentAttentionPreferences, subscribeAgentAttentionPreferences, agentAttentionStorageKey }=await import('./agentAttentionStore.ts');
test('preferences have independent safe defaults, merge storage and sync windows',()=>{
  assert.deepEqual(normalizeAgentAttentionPreferences(null),{enabled:true,desktop:false});
  assert.deepEqual(normalizeAgentAttentionPreferences({enabled:'false',desktop:true}),{enabled:true,desktop:true});
  let calls=0;const stop=subscribeAgentAttentionPreferences(()=>calls++);
  setAgentAttentionPreferences({desktop:true});assert.equal(getAgentAttentionPreferences().desktop,true);
  values.set(agentAttentionStorageKey,JSON.stringify({enabled:false,desktop:true}));
  handlers.get('storage')({key:agentAttentionStorageKey});assert.equal(getAgentAttentionPreferences().enabled,false);
  setAgentAttentionPreferences({desktop:false});assert.equal(getAgentAttentionPreferences().enabled,false);
  assert.equal(calls,3);stop();
  assert.equal(values.has('dssh.terminal.commandNotifications'),false);
});
