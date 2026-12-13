import {test} from 'node:test';import assert from 'node:assert/strict';
import {editableResultSource,originalGridRow} from './gridEditing.ts';
const columns=['id','name'].map(name=>({name,typeName:'text',nullable:true,origin:{schema:'db',table:'users',column:name}}));
test('editing requires one actual table, exact origins and a simple projection',()=>{
 for(const sql of ['select * from db.users','SELECT id, name FROM "db"."users";'])assert.deepEqual(editableResultSource(sql,columns),{schema:'db',table:'users'});
 for(const sql of ['select count(*) from db.users','select * from db.users join db.other using(id)','select * from db.users;delete from db.users','select * from other.users'])assert.equal(editableResultSource(sql,columns),null);
 assert.equal(editableResultSource('select * from db.users',[columns[0],{...columns[1],origin:null}]),null);
 assert.equal(editableResultSource('select * from db.users',[columns[0],columns[0]]),null);
});
test('row identity never uses missing, null, binary or truncated keys',()=>{
 const cell=value=>({value,isNull:false,truncated:false,binary:false});
 assert.deepEqual(originalGridRow(columns,[cell('9007199254740993'),cell('')],['id']),[{column:'id',value:'9007199254740993'},{column:'name',value:''}]);
 for(const invalid of [null,{...cell('1'),isNull:true},{...cell('1'),truncated:true},{...cell('1'),binary:true}])assert.throws(()=>originalGridRow(columns,[invalid,cell('v')],['id']));
 assert.throws(()=>originalGridRow(columns,[cell('1'),cell('v')],['absent']));
});
