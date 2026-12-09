import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareDatabaseWindowClose} from './windowClose.ts';
function setup(){
 const events=[];const controls=new Map();const panes=new Map();
 let sessions=['one','two'].map(id=>({id,generation:1,status:'ready',transactionState:id==='two'?'open':'idle'}));
 for(const session of sessions){const control={revision:1,busy:false,frozen:false};controls.set(session.id,control);panes.set(session.id,{identity:()=>control,revision:()=>control.revision,busy:()=>control.busy,freeze:()=>{control.frozen=true;events.push(`freeze:${session.id}`);},thaw:()=>{control.frozen=false;events.push(`thaw:${session.id}`);}});}
 const options={panes:()=>panes,allowed:()=>true,list:async()=>structuredClone(sessions),confirm:async(s,tx)=>{events.push(`confirm:${s.id}:${tx}`);return true;},close:async(s,tx)=>events.push(`close:${s.id}:${tx}`)};
 return {options,events,controls,panes,setSessions:value=>sessions=value,getSessions:()=>sessions};
}
test('window prepare collects every decision without closing, cancel restores all drafts',async()=>{
 const f=setup();const plan=await prepareDatabaseWindowClose(f.options);assert.ok(plan?.valid());assert.equal(f.events.some(e=>e.startsWith('close:')),false);assert.ok([...f.controls.values()].every(c=>c.frozen));plan.cancel();plan.cancel();assert.equal(plan.valid(),false);assert.ok([...f.controls.values()].every(c=>!c.frozen));assert.equal(f.events.filter(e=>e.startsWith('thaw:')).length,2);
});
test('later cancellation preserves previously approved sessions and thaws every pane',async()=>{
 const f=setup();f.options.confirm=async s=>s.id!=='two';assert.equal(await prepareDatabaseWindowClose(f.options),null);assert.ok([...f.controls.values()].every(c=>!c.frozen));assert.equal(f.events.some(e=>e.startsWith('close:')),false);
});
test('running task, pending submission or failed state read never closes a session',async()=>{
 for(const mode of ['running','cancelling','submission','read-error']){const f=setup();if(mode==='submission')f.controls.get('one').busy=true;else if(mode==='read-error')f.options.list=async()=>{throw new Error('synthetic read failure');};else f.getSessions()[1].status=mode;
 await assert.rejects(prepareDatabaseWindowClose(f.options));assert.equal(f.events.some(e=>e.startsWith('close:')),false);assert.ok([...f.controls.values()].every(c=>!c.frozen));}
});
test('commit rechecks all native identities and transactions before releasing any resource',async()=>{
 for(const mode of ['new-session','generation','transaction','running']){const f=setup();const plan=await prepareDatabaseWindowClose(f.options);const fresh=structuredClone(f.getSessions());if(mode==='new-session')fresh.push({...fresh[0],id:'late'});if(mode==='generation')fresh[0].generation++;if(mode==='transaction')fresh[0].transactionState='possible';if(mode==='running')fresh[1].status='running';f.setSessions(fresh);await assert.rejects(plan.commit());assert.equal(f.events.some(e=>e.startsWith('close:')),false);plan.cancel();}
});
test('changed document, pane membership or cancelled owner invalidates a prepared close',async()=>{
 for(const mode of ['document','membership','owner']){const f=setup();let allowed=true;f.options.allowed=()=>allowed;const plan=await prepareDatabaseWindowClose(f.options);if(mode==='document')f.controls.get('one').revision++;if(mode==='membership')f.panes.delete('two');if(mode==='owner')allowed=false;assert.equal(plan.valid(),false);await assert.rejects(plan.commit());assert.equal(f.events.some(e=>e.startsWith('close:')),false);plan.cancel();assert.ok([...f.controls.values()].every(c=>!c.frozen));}
});
test('commit closes only confirmed owner sessions and preserves transaction decisions',async()=>{
 const f=setup();const plan=await prepareDatabaseWindowClose(f.options);await plan.commit();assert.deepEqual(f.events.filter(e=>e.startsWith('close:')),['close:one:false','close:two:true']);plan.cancel();
});

test('failed close stops later commits and cancellation restores remaining panes',async()=>{
 const f=setup();f.options.close=async s=>{f.events.push(`attempt:${s.id}`);throw new Error('synthetic close failure');};const plan=await prepareDatabaseWindowClose(f.options);await assert.rejects(plan.commit(),/close failure/);assert.deepEqual(f.events.filter(e=>e.startsWith('attempt:')),['attempt:one']);plan.cancel();assert.ok([...f.controls.values()].every(c=>!c.frozen));
});
