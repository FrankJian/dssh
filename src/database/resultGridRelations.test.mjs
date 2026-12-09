import assert from 'node:assert/strict';
import test from 'node:test';
import {relatedRowJump} from './resultGridRelations.ts';

const edge={key:'orders.customer_id',from:{schema:'public',table:'orders',kind:'table'},to:{schema:'public',table:'customers',kind:'table'},foreignKey:{name:'fk',columns:['customer_id','tenant_id'],targetSchema:'public',targetTable:'customers',targetColumns:['id','tenant_id'],validated:true}};
const columns=[
 {name:'customer_id',origin:{schema:'public',table:'orders',column:'customer_id'}},
 {name:'tenant_id',origin:{schema:'public',table:'orders',column:'tenant_id'}},
 {name:'sum',origin:null},
];
const cell=(value,extra={})=>({value,isNull:false,truncated:false,binary:false,...extra});

test('associated row jump uses every real key column in order',()=>{
 const result=relatedRowJump([edge],columns,[cell('7'),cell('9'),cell('100')]);
 assert.equal(result.ok,true);
 assert.deepEqual(result.values,['7','9']);
});

test('associated row jump rejects NULL, truncated, expression and wrong-origin keys',()=>{
 assert.equal(relatedRowJump([edge],columns,[cell('7',{isNull:true}),cell('9'),cell('1')]).ok,false);
 assert.equal(relatedRowJump([edge],columns,[cell('7'),cell('9',{truncated:true}),cell('1')]).ok,false);
 assert.equal(relatedRowJump([edge],[columns[0],{...columns[1],origin:null},columns[2]],[cell('7'),cell('9'),cell('1')]).ok,false);
 assert.equal(relatedRowJump([edge],[columns[0],{...columns[1],origin:{schema:'public',table:'other',column:'tenant_id'}},columns[2]],[cell('7'),cell('9'),cell('1')]).ok,false);
});

test('associated row jump does not guess when the row has no matching relation',()=>{
 const result=relatedRowJump([{...edge,foreignKey:{...edge.foreignKey,columns:['other']}}],columns,[cell('7'),cell('9'),cell('1')]);
 assert.equal(result.ok,false);
 assert.match(result.message,/没有可用/);
});
