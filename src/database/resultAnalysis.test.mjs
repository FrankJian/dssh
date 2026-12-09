import {test} from 'node:test';import assert from 'node:assert/strict';
import {selectionStatistics,formatJsonDetail} from './resultAnalysis.ts';
const cell=(value,extra={})=>({value,isNull:false,truncated:false,binary:false,...extra});
test('background statistics preserve integers and decimals and declare excluded numeric values',()=>{
 const result=selectionStatistics([[cell('9007199254740993'),cell('0.10'),cell('not numeric')],[cell('9007199254740994'),cell('0.20'),cell('')],[cell('NaN'),cell('',{isNull:true}),cell('')]], [true,true,false]);
 assert.equal(result.sum,'18014398509481987.3');assert.equal(result.min,'0.1');assert.equal(result.max,'9007199254740994');assert.equal(result.nulls,1);assert.equal(result.numeric,4);assert.equal(result.excluded,1);assert.equal(result.empty,2);
 assert.equal(selectionStatistics([[cell('1e1000000')]], [true]).excluded,1);
 assert.throws(()=>selectionStatistics([Array.from({length:10001},()=>cell('1'))],[true]));
});
test('JSON detail preserves number literals and treats markup as plain text with depth limits',()=>{
 const source='{"integer":9007199254740993,"decimal":0.1000000000000000001,"text":"<script>bad()</script>"}';
 const result=formatJsonDetail(source);assert.ok(result.includes('9007199254740993'));assert.ok(result.includes('0.1000000000000000001'));assert.deepEqual(JSON.parse(result),JSON.parse(source));assert.ok(result.includes('<script>'));
 assert.throws(()=>formatJsonDetail('['.repeat(65)+'0'+']'.repeat(65)));assert.throws(()=>formatJsonDetail('invalid'));assert.throws(()=>formatJsonDetail('x'.repeat(8193)));
});
