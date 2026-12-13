import assert from 'node:assert/strict';
import test from 'node:test';
import {acceptDatabaseHandoff} from './handoffTarget.ts';

function deps(overrides={}){
 const calls=[];
 return {calls,
  async claimDatabaseHandoff(id){calls.push(['claim',id]);},
  async getDatabaseHandoffSnapshot(id){calls.push(['snapshot',id]);return 'state';},
  async commitDatabaseHandoff(id){calls.push(['commit',id]);return {id:'session-a',generation:'new'};},
  async abortDatabaseHandoff(id){calls.push(['abort',id]);},
  ...overrides,
 };
}

test('target claims then commits the single-use token',async()=>{
 const d=deps();
 const session=await acceptDatabaseHandoff('h1',d,snapshot=>{assert.equal(snapshot,'state');d.calls.push(['restore']);});
 assert.equal(session.generation,'new');
 assert.deepEqual(d.calls.map(c=>c[0]),['claim','snapshot','restore','commit']);
});

test('target commit failure aborts and does not report success',async()=>{
 const d=deps({async commitDatabaseHandoff(){throw new Error('changed');}});
 await assert.rejects(()=>acceptDatabaseHandoff('h1',d,snapshot=>{assert.equal(snapshot,'state');d.calls.push(['restore']);}),/changed/);
 assert.ok(d.calls.some(c=>c[0]==='abort'));
});

test('target restoration failure aborts before ownership changes',async()=>{
 const d=deps();
 await assert.rejects(()=>acceptDatabaseHandoff('h1',d,()=>{throw new Error('invalid snapshot');}),/invalid snapshot/);
 assert.deepEqual(d.calls.map(c=>c[0]),['claim','snapshot','abort']);
});
