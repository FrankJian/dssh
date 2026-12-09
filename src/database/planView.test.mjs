import test from 'node:test';import assert from 'node:assert/strict';
import {planStatement} from './planView.ts';
test('plan statements are single, engine-shaped and never double-wrapped',()=>{
 assert.deepEqual(planStatement('SELECT 1','plan','postgres'),{ok:true,sql:'EXPLAIN SELECT 1'});
 assert.deepEqual(planStatement('SELECT 1;','plan','postgres'),{ok:true,sql:'EXPLAIN SELECT 1'});
 assert.deepEqual(planStatement('SELECT 1','analyze','postgres'),{ok:true,sql:'EXPLAIN ANALYZE SELECT 1'});
 assert.deepEqual(planStatement('SELECT 1','analyze','mariadb'),{ok:true,sql:'EXPLAIN ANALYZE SELECT 1'});
 assert.deepEqual(planStatement('SELECT 1','plan','sqlite'),{ok:true,sql:'EXPLAIN QUERY PLAN SELECT 1'});
 assert.deepEqual(planStatement('UPDATE orders SET x=1 WHERE id=2','analyze','mysql'),{ok:true,sql:'EXPLAIN ANALYZE UPDATE orders SET x=1 WHERE id=2'});
});
test('plan statements reject empty, oversized, nested and multi-statement input',()=>{
 assert.equal(planStatement('   ','plan','postgres').ok,false);
 assert.equal(planStatement('x'.repeat(2*1024*1024+1),'plan','postgres').ok,false);
 assert.equal(planStatement('EXPLAIN SELECT 1','plan','postgres').ok,false);
 assert.equal(planStatement('DESC orders','plan','mysql').ok,false);
 assert.equal(planStatement('SELECT 1;DROP TABLE orders','plan','postgres').ok,false);
 assert.equal(planStatement('SELECT 1; -- trailing comment','plan','postgres').ok,false);
 assert.equal(planStatement('SELECT 1','analyze','sqlite').ok,false);
 assert.equal(planStatement('SELECT 1','analyze','future-engine').ok,false);
});
