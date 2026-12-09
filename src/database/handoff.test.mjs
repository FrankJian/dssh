import assert from 'node:assert/strict';
import test from 'node:test';
import {transferDatabaseSession} from './handoff.ts';
import {databaseContractFixture} from './contracts.fixture.ts';

const target={sessionId:'session-a',sessionGeneration:'old-generation'};
const session={...structuredClone(databaseContractFixture.session),id:'session-a',generation:'new-generation'};

function deps(overrides={}){
 const calls=[];
 return {calls,
  async prepare(){calls.push(['prepare']);return {id:'handoff-1',sourceWindow:'main',targetWindow:'detached-database-1',session,expiresInSeconds:60};},
  async claim(id){calls.push(['claim',id]);return {id,sourceWindow:'main',targetWindow:'detached-database-1',session,expiresInSeconds:0};},
  async commit(id){calls.push(['commit',id]);return session;},
  async abort(id){calls.push(['abort',id]);},
  async open(){calls.push(['open']);},
  ...overrides,
 };
}

test('successful transfer claims and commits exactly one token',async()=>{
 const d=deps();
 const result=await transferDatabaseSession(target,'detached-database-1',d);
 assert.equal(result.committed,true);
 assert.equal(result.session.generation,'new-generation');
 assert.deepEqual(d.calls.map(call=>call[0]),['prepare','open','claim','commit']);
 assert.ok(!d.calls.some(call=>call[0]==='abort'));
});

test('window failure aborts the prepared handoff and keeps the source session',async()=>{
 const d=deps({async open(){throw new Error('原生窗口创建失败。')}});
 const result=await transferDatabaseSession(target,'detached-database-1',d);
 assert.equal(result.committed,false);
 assert.match(result.message,/窗口创建失败/);
 assert.deepEqual(d.calls.map(call=>call[0]),['prepare','abort']);
});

test('claim failure (target stale or expired) aborts and never commits',async()=>{
 const d=deps({async claim(){throw new Error('交接已失效。')}});
 const result=await transferDatabaseSession(target,'detached-database-1',d);
 assert.equal(result.committed,false);
 assert.ok(d.calls.some(call=>call[0]==='abort'));
 assert.ok(!d.calls.some(call=>call[0]==='commit'));
});

test('prepare rejection never opens a new window',async()=>{
 const d=deps({async prepare(){throw new Error('会话仍有未结束事务。')}});
 const result=await transferDatabaseSession(target,'detached-database-1',d);
 assert.equal(result.committed,false);
 assert.deepEqual(d.calls,[]);
});
