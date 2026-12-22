import test from 'node:test';import assert from 'node:assert/strict';
import {browseRequestFromDrafts,browseRequestFromStructure,catalogColumnDetail,catalogHeadings,catalogObjects,catalogStructure,defaultDatabaseSchema,isInternalDatabaseSchema} from './catalogView.ts';
const cell=text=>({text,truncated:false});
const page=(columns,rows,status='complete',note=null)=>({cacheVersion:'1',status,columns,rows,next:null,visibleOnly:true,note});
const columns=page(['name','ordinal','type','not_null','default_value','pk','hidden'],[
 [cell('b'),cell('2'),cell('text'),cell('false'),cell(null),cell('2'),cell('0')],
 [cell('id'),cell('1'),cell('integer'),cell('true'),cell(null),cell('1'),cell('0')],
]);
const indexes=page(['index_name','is_unique','is_primary','is_valid','position','column_name','is_key','descending','nulls_first','expression','predicate','definition'],[
 [cell('orders_pkey'),cell('true'),cell('true'),cell('true'),cell('1'),cell('id'),cell('true'),cell('false'),cell('false'),cell(null),cell(null),cell('CREATE UNIQUE INDEX orders_pkey ON orders(id)')],
 [cell('orders_name'),cell('false'),cell('false'),cell('true'),cell('1'),cell('a'),cell('true'),cell('false'),cell('false'),cell(null),cell(null),cell('CREATE INDEX orders_name ON orders(a,b)')],
 [cell('orders_name'),cell('false'),cell('false'),cell('true'),cell('2'),cell('b'),cell('true'),cell('false'),cell('false'),cell(null),cell(null),cell('CREATE INDEX orders_name ON orders(a,b)')],
]);
const foreignKeys=page(['constraint_name','position','column_name','target_schema','target_table','target_column','validated'],[
 [cell('pair'),cell('1'),cell('a'),cell('public'),cell('parent'),cell('x'),cell('true')],
 [cell('pair'),cell('2'),cell('b'),cell('public'),cell('parent'),cell('y'),cell('true')],
]);
const ddl=page(['name','kind','definition'],[[cell('orders'),cell('table'),cell('CREATE TABLE orders(id integer primary key)')]]);
test('composite primary key order follows complete index metadata rather than physical column order',()=>{
 const reversed=page(indexes.columns,[
  indexes.rows[0].map((value,index)=>index===4?cell('1'):index===5?cell('b'):value),
  indexes.rows[0].map((value,index)=>index===4?cell('2'):index===5?cell('id'):value),
 ]);
 assert.deepEqual(catalogStructure(columns,reversed,null,null,true).primaryKey,['b','id']);
 assert.deepEqual(catalogStructure(columns,{...reversed,status:'truncated'},null,null,true).primaryKey,['id','b']);
});
test('structure merges bounded pages and keeps composite key order',()=>{
 const structure=catalogStructure(columns,indexes,foreignKeys,ddl,true);
 assert.deepEqual(structure.columns.map(c=>c.name),['id','b']);
 assert.deepEqual(structure.primaryKey,['id','b']);
 assert.deepEqual(structure.indexes.find(index=>index.name==='orders_name').columns,['a','b']);
 assert.deepEqual(structure.foreignKeys[0].columns,['a','b']);
 assert.deepEqual(structure.foreignKeys[0].targetColumns,['x','y']);
 assert.equal(structure.ddl,'CREATE TABLE orders(id integer primary key)');
 assert.equal(structure.status,'complete');
});
test('catalog dialects map MySQL auto increment and SQLite primary keys by header',()=>{
 const mysqlColumns=page(['name','ordinal','type','nullable','default_value','column_key','extra','generated'],[
  [cell('id'),cell('1'),cell('int unsigned'),cell('NO'),cell(null),cell('PRI'),cell('auto_increment'),cell('')],
  [cell('email'),cell('2'),cell('varchar(100)'),cell('NO'),cell(null),cell('UNI'),cell(''),cell('')],
 ]);
 const mysqlIndexes=page(['index_name','non_unique','position','column_name','direction','prefix_length','kind','expression','visible'],[
  [cell('PRIMARY'),cell('0'),cell('1'),cell('id'),cell('A'),cell(null),cell('BTREE'),cell(null),cell('YES')],
  [cell('uk_email'),cell('0'),cell('1'),cell('email'),cell('A'),cell(null),cell('BTREE'),cell(null),cell('YES')],
 ]);
 const mysql=catalogStructure(mysqlColumns,mysqlIndexes,null,null,true);
 assert.equal(catalogColumnDetail(mysql.columns[0]),'int unsigned (auto increment)');
 assert.deepEqual(mysql.primaryKey,['id']);
 assert.deepEqual(mysql.indexes.map(index=>[index.name,index.unique,index.primary]),[['PRIMARY',true,true],['uk_email',true,false]]);

 const sqliteColumns=page(['name','ordinal','type','not_null','default_value','pk','hidden'],[
  [cell('id'),cell('0'),cell('INTEGER'),cell('false'),cell(null),cell('1'),cell('0')],
  [cell('body'),cell('1'),cell('TEXT'),cell('true'),cell("'x'"),cell('0'),cell('0')],
 ]);
 const sqliteIndexes=page(['index_name','is_unique','origin','partial','position','column_name','descending','collation','is_key'],[
  [cell('sqlite_autoindex_notes_1'),cell('1'),cell('u'),cell('0'),cell('1'),cell('body'),cell('0'),cell('BINARY'),cell('1')],
 ]);
 const sqlite=catalogStructure(sqliteColumns,sqliteIndexes,null,null,true);
 assert.deepEqual(sqlite.primaryKey,['id']);
 assert.equal(sqlite.indexes[0].unique,true);
 assert.equal(catalogColumnDetail(sqlite.columns[1]),"TEXT = 'x'");
});

test('schema defaults keep business catalogs visible and identify engine internals',()=>{
 const mysql=['fixture','information_schema','mysql','performance_schema','sys'];
 assert.equal(defaultDatabaseSchema('mysql',mysql,{database:'fixture'}),'fixture');
 assert.equal(defaultDatabaseSchema('mysql',['information_schema','sales','mysql'],{database:'fixture'}),'sales');
 assert.equal(defaultDatabaseSchema('mariadb',mysql,{database:'fixture'}),'fixture');
 assert.equal(defaultDatabaseSchema('postgres',['information_schema','public','sales'],{database:'fixture',schema:'sales'}),'sales');
 assert.equal(defaultDatabaseSchema('postgres',['information_schema','public'],{database:'fixture',schema:'missing'}),'public');
 assert.equal(defaultDatabaseSchema('sqlite',['main'],null),'main');
 assert.equal(defaultDatabaseSchema('unknown',['other'],null),'other');
 for(const schema of ['information_schema','mysql','performance_schema','sys'])assert.equal(isInternalDatabaseSchema('mysql',schema),true);
 assert.equal(isInternalDatabaseSchema('postgres','pg_catalog'),true);
 assert.equal(isInternalDatabaseSchema('postgres','public'),false);
 assert.equal(isInternalDatabaseSchema('sqlite','main'),false);
});
test('structure reports permission/unsupported explicitly instead of guessing',()=>{
 const permission=catalogStructure(columns,null,null,null,true);
 assert.equal(catalogStructure(columns,page([],[],'permissionRequired','无权读取索引'),null,null,true).status,'permissionRequired');
 assert.equal(catalogStructure(columns,page([],[],'unsupported','无 DDL'),null,page([],[],'unsupported','无 DDL'),true).note,'无 DDL');
 assert.equal(permission.columns.length,2);
 assert.deepEqual(catalogHeadings({section:'objects'}),['名称','类型']);
 assert.deepEqual(catalogObjects(page(['name','kind'],[[cell('orders'),cell('view')]])),[{name:'orders',kind:'view'}]);
});
test('browse request uses primary key when available and stays bounded',()=>{
 const structure=catalogStructure(columns,indexes,foreignKeys,ddl,true);
 // PostgreSQL reports pk position 2 for the second composite member too, so the
 // stable order is the full primary key rather than the first column alone.
 assert.deepEqual(browseRequestFromStructure(structure,['id','b']),{ok:true,columns:['id','b'],sorts:[{column:'id',direction:'asc',nulls:'last'},{column:'b',direction:'asc',nulls:'last'}]});
 const noKey=catalogStructure(columns,null,null,null,true);
 assert.deepEqual(browseRequestFromStructure({...noKey,primaryKey:[]},['b','id']),{ok:true,columns:['b','id'],sorts:[]});
 assert.equal(browseRequestFromStructure(noKey,['missing']).ok,false);
 assert.equal(browseRequestFromStructure(noKey,[]).ok,false);
});
test('browse drafts keep literal filters, validate columns and default to a stable sort',()=>{
 const structure=catalogStructure(columns,indexes,foreignKeys,ddl,true);
 const built=browseRequestFromDrafts(structure,{
  columns:['id','b','missing'],
  filters:[
   {column:'b',op:'contains',value:"50%_off');DROP TABLE orders;--"},
   {column:'id',op:'isNull',value:'ignored'},
  ],
  sorts:[{column:'b',direction:'desc',nulls:'first'},{column:'b',direction:'asc',nulls:'last'}],
 });
 assert.deepEqual(built,{ok:true,columns:['id','b'],filters:[
  {column:'b',op:'contains',value:"50%_off');DROP TABLE orders;--"},
  {column:'id',op:'isNull',value:null},
 ],sorts:[{column:'b',direction:'desc',nulls:'first'}]});
 // Without an explicit sort, the primary key provides the keyset tiebreak.
 const fallback=browseRequestFromDrafts(structure,{columns:['b','id'],filters:[],sorts:[]});
 assert.deepEqual(fallback.ok&&fallback.sorts,[{column:'id',direction:'asc',nulls:'last'},{column:'b',direction:'asc',nulls:'last'}]);
 assert.equal(browseRequestFromDrafts(structure,{columns:[],filters:[],sorts:[]}).ok,false);
 assert.equal(browseRequestFromDrafts(structure,{columns:['id'],filters:[{column:'id',op:'eq',value:''}],sorts:[]}).ok,false);
 assert.equal(browseRequestFromDrafts(structure,{columns:['id'],filters:[{column:'missing',op:'eq',value:'1'}],sorts:[]}).ok,false);
 assert.equal(browseRequestFromDrafts(structure,{columns:['id'],filters:[],sorts:[{column:'missing',direction:'asc',nulls:'last'}]}).ok,false);
});
test('MySQL DEFAULT_GENERATED remains editable while expression-generated columns do not',()=>{
 const metadata=page(['name','ordinal','type','nullable','default_value','column_key','extra','generated'],[
  [cell('created_at'),cell('1'),cell('datetime'),cell('NO'),cell('CURRENT_TIMESTAMP'),cell(''),cell('DEFAULT_GENERATED'),cell('')],
  [cell('computed'),cell('2'),cell('int'),cell('YES'),cell(null),cell(''),cell('STORED GENERATED'),cell('1 + 1')],
 ]);
 const result=catalogStructure(metadata,null,null,null,true);
 assert.equal(result.columns[0].generated,false);assert.equal(result.columns[1].generated,true);
 assert.equal(catalogColumnDetail(result.columns[0]),'datetime = CURRENT_TIMESTAMP');
});
