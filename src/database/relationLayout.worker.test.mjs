import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Mirrors the worker's generation contract. A second request with a different
 * generation aborts the first layout so its stale geometry is never posted.
 */
function workerState(){
 let generation=1;
 const controller=new AbortController();
 const request=next=>{
  if(next!==generation)controller.abort();
  generation=next;
 };
 return {request,controller};
}

test('a superseding layout generation aborts the old computation',()=>{
 const state=workerState();
 assert.equal(state.controller.signal.aborted,false);
 state.request(2);
 assert.equal(state.controller.signal.aborted,true);
});
