import test from 'node:test';import assert from 'node:assert/strict';
import {csvHeader,csvLine,jsonLine,exportRangeProblem,exportRow} from './exportFormat.ts';
const cell=(value,{isNull=false,truncated=false,binary=false}={})=>({value,isNull,truncated,binary});
test('CSV preserves quotes, commas, CR/LF, unicode and explicit empty vs NULL',()=>{
 const row=[cell('a,b'),cell('say "hi"'),cell('line1\nline2'),cell('中🙂'),cell('',{isNull:true}),cell('NULL')];
 assert.equal(csvLine(row),'"a,b","say ""hi""","line1\nline2",中🙂,,NULL\r\n');
 assert.equal(csvHeader([{name:'plain'},{name:'needs,"quote"'}] ),'plain,"needs,""quote"""\r\n');
});
test('JSON Lines keeps NULL distinct, marks truncated previews and tags binary hex',()=>{
 const columns=[{name:'id'},{name:'note'},{name:'big'},{name:'blob'},{name:'num'}];
 const line=jsonLine(columns,[cell('1'),cell('',{isNull:true}),cell('pref',{truncated:true}),cell('00ff',{binary:true}),cell('9007199254740993')]);
 assert.equal(line,'{"id":"1","note":null,"big":{"preview":"pref","truncated":true},"blob":{"encoding":"hex","value":"00ff"},"num":"9007199254740993"}\n');
});
test('export refuses empty or partially evicted ranges',()=>{
 assert.equal(exportRangeProblem(0,0),'当前结果集没有可导出的行。');
 assert.match(exportRangeProblem(100,20),/淘汰/);
 assert.equal(exportRangeProblem(100,0),null);
});
test('exports distinguish empty, preview and binary values',()=>{
 assert.equal(csvLine([cell(''),cell('00ff',{binary:true})]),'"",\\x00ff\r\n');
 assert.equal(exportRow('csv',[{name:'v'}],[cell('abc',{truncated:true})]),'abc… [预览]\r\n');
 assert.equal(exportRow('csv',[{name:'v'}],[cell('00ff',{binary:true})]),'\\x00ff\r\n');
});
