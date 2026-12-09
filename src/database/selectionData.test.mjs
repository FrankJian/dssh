import {test} from 'node:test';import assert from 'node:assert/strict';
import {selectedCells,selectionTsv} from './selectionData.ts';
const value=(text,extra={})=>({value:text,isNull:false,binary:false,truncated:false,...extra});
test('selection copies exact strings with TSV escaping and explicit NULL/binary',()=>{
 const cells=[[value('9007199254740993'),value('a\t"b\n')],[value('',{isNull:true}),value('00ff',{binary:true})]];
 const result=selectedCells({anchor:[1,1],focus:[0,0]},(r,c)=>cells[r][c]);assert.equal(selectionTsv(result),'9007199254740993\t"a\t""b\n"\nNULL\t\\x00ff');
});
test('copy rejects oversized, evicted and preview ranges before partial clipboard output',()=>{
 let reads=0;assert.throws(()=>selectedCells({anchor:[0,0],focus:[999,99]},()=>{reads++;return value('');}),/10,000/);assert.equal(reads,0);
 for(const cell of [null,value('preview',{truncated:true})])assert.throws(()=>selectedCells({anchor:[0,0],focus:[0,0]},()=>cell));
 assert.throws(()=>selectedCells({anchor:[0,0],focus:[9999,0]},()=>value('😀'.repeat(1000))),/8 MiB/);
});
