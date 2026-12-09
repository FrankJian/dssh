import assert from 'node:assert/strict';
import test from 'node:test';
import {detachDatabaseTab,waitForHandoffCommit} from './detachSource.ts';

const live={id:'session-a',generation:'gen-1',profileId:'profile-a',status:'ready',transactionState:'idle'};
function deps(overrides={}){
 const calls=[];
 return {calls,
  async listSessions(){calls.push(['list']);return [live];},
  async prepare(){calls.push(['prepare']);return {id:'h1',sourceWindow:'main',targetWindow:'detached-database-1',session:live,expiresInSeconds:60};},
  async abort(id){calls.push(['abort',id]);},
  async open(request){calls.push(['open',request.handoffId]);return {label:'detached-database-1',parentLabel:'main',kind:'database',title:request.title,terminal:null,sftp:null,workbench:{databaseHandoffId:request.handoffId}};},
  async status(id){calls.push(['status',id]);return {state:'committed'};},
  ...overrides,
 };
}

test('idle tab prepares a token and opens a target window with it',async()=>{
 const d=deps();
 const result=await detachDatabaseTab('session-a','SQL · Alpha',false,d);
 assert.equal(result.ok,true);
 assert.deepEqual(d.calls.map(c=>c[0]),['list','prepare','open','status']);
});

test('running tab is rejected before any token or window exists',async()=>{
 const d=deps();
 const result=await detachDatabaseTab('session-a','SQL',true,d);
 assert.equal(result.ok,false);
 assert.deepEqual(d.calls,[]);
});

test('window failure aborts the token and keeps the source tab',async()=>{
 const d=deps({async open(){throw new Error('原生窗口创建失败。')}});
 const result=await detachDatabaseTab('session-a','SQL',false,d,{intervalMs:1,timeoutMs:30});
 assert.equal(result.ok,false);
 assert.match(result.message,/窗口创建失败/);
 assert.ok(d.calls.some(c=>c[0]==='abort'));
});

test('missing session does not prepare or open',async()=>{
 const d=deps({async listSessions(){return [];}});
 const result=await detachDatabaseTab('missing','SQL',false,d);
 assert.equal(result.ok,false);
 assert.deepEqual(d.calls,[]);
});

test('does not report success until the target commits ownership',async()=>{
 const d=deps({async status(){return {state:'claimed'};}});
 const result=await detachDatabaseTab('session-a','SQL',false,d,{intervalMs:1,timeoutMs:30});
 assert.equal(result.ok,false);
 assert.match(result.message,/超时/);
 assert.ok(d.calls.some(c=>c[0]==='abort'));
});

test('waitForHandoffCommit waits through claimed and fails on expiry',async()=>{
 const states=[{state:'claimed'},{state:'committed'}];
 await waitForHandoffCommit('h1',async()=>states.shift(),{intervalMs:1,timeoutMs:50});
 await assert.rejects(()=>waitForHandoffCommit('h2',async()=>({state:'expired'}),{intervalMs:1}),/过期/);
 await assert.rejects(()=>waitForHandoffCommit('h3',async()=>({state:'missing'}),{intervalMs:1}),/失效/);
});
