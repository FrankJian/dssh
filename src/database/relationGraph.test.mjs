import assert from 'node:assert/strict';
import test from 'node:test';
import {RELATION_EDGE_LIMIT,RELATION_NODE_LIMIT,RELATION_TABLE_LIMIT,associatedRowFilter,expandRelationNodes,joinPreview,layoutRelationGraph,loadRelationGraph,mergeRelationGraph,relationNodeId,relationScopeFromPages,resultForeignKeyValues} from './relationGraph.ts';
import {catalogStructure} from './catalogView.ts';

const cell=text=>({text,truncated:false});
const page=(rows,status='complete')=>({cacheVersion:'1',status,columns:[],rows,next:null,visibleOnly:true,note:null});
const fkPage=(name,columns,targets,targetTable='parent',positionOffset=0)=>page(columns.map((column,index)=>[cell(name),cell(String(index+1+positionOffset)),cell(column),cell('public'),cell(targetTable),cell(targets[index])]));
const columnPage=(names)=>page(names.map((name,index)=>[cell(name),cell(String(index+1)),cell('text'),cell('true'),cell(null),cell('1'),cell('false')]));

test('scope merges bounded object pages without duplicate tables', () => {
  const scope=relationScopeFromPages([
    {schema:'public',page:page([[cell('orders'),cell('table')],[cell('origin'),cell('table')]])},
    {schema:'public',page:page([[cell('orders'),cell('table')]])},
    {schema:'sales',page:page([[cell('orders'),cell('table')]])},
  ]);
  assert.equal(scope.tables.length,3);
  assert.equal(scope.status,'complete');
});

test('scope truncates at the table budget without dropping the first pages', () => {
  const first=Array.from({length:RELATION_TABLE_LIMIT},(_,index)=>[cell(`table_${String(index).padStart(3,'0')}`),cell('table')]);
  const scope=relationScopeFromPages([
    {schema:'public',page:page(first)},
    {schema:'sales',page:page([[cell('later'),cell('table')]])},
  ]);
  assert.equal(scope.tables.length,RELATION_TABLE_LIMIT);
  assert.equal(scope.truncated,true);
  assert.equal(scope.status,'truncated');
  assert.equal(scope.tables[0].name,'table_000');
  assert.ok(!scope.tables.some(table=>table.name==='later'));
});

test('graph loads real foreign keys and materializes referenced nodes', async () => {
  const calls=[];
  const lookup={async catalog(request){
    calls.push(request.query.section);
    if(request.query.section==='objects')return page([[cell('orders'),cell('table')]]);
    if(request.query.section==='foreignKeys')return fkPage('orders_customer',['customer_id'],['id'],'customers');
    if(request.query.section==='columns')return columnPage(['customer_id']);
    if(request.query.section==='indexes')return page([]);
    return page([[cell('orders'),cell('table'),cell('CREATE TABLE orders(id int)')]]);
  }};
  const {graph,structures}=await loadRelationGraph({sessionId:'s',sessionGeneration:'g'},['public'],{current:()=>true,lookup});
  assert.equal(graph.edges.length,1);
  assert.equal(graph.edges[0].foreignKey.name,'orders_customer');
  assert.equal(graph.edges[0].foreignKey.columns[0],'customer_id');
  assert.equal(graph.nodes.length,2);
  assert.ok(graph.nodes.some(node=>node.table==='customers'));
  assert.ok(structures.get(relationNodeId({schema:'public',table:'orders'})).foreignKeys.length===1);
});

test('graph cuts off at node and edge budgets and marks truncation', async () => {
  const many=Array.from({length:RELATION_NODE_LIMIT+20},(_,index)=>[cell(`t${index}`),cell('table')]);
  const lookup={async catalog(request){
    if(request.query.section==='objects')return page(many);
    if(request.query.section==='foreignKeys')return page(Array.from({length:RELATION_EDGE_LIMIT+10},(_,index)=>[cell(`fk${index}`),cell('1'),cell('id'),cell('public'),cell(`t${index}`),cell('id')]));
    if(request.query.section==='columns')return columnPage(['id']);
    return page([]);
  }};
  const {graph}=await loadRelationGraph({sessionId:'s',sessionGeneration:'g'},['public'],{current:()=>true,lookup});
  assert.ok(graph.nodes.length<=RELATION_NODE_LIMIT);
  assert.ok(graph.edges.length<=RELATION_EDGE_LIMIT);
  assert.equal(graph.status,'truncated');
});

test('discarded graph loads return no nodes', async () => {
  let current=true;
  const lookup={async catalog(){
    current=false;
    return page([[cell('orders'),cell('table')]]);
  }};
  const {graph}=await loadRelationGraph({sessionId:'s',sessionGeneration:'g'},['public'],{current:()=>current,lookup});
  assert.equal(graph.nodes.length,0);
});

test('node expansion reads only the selected table and merges incrementally',async()=>{
 const calls=[];
 const lookup={async catalog(request){
  calls.push(`${request.query.section}:${request.query.object}`);
  if(request.query.section==='foreignKeys')return fkPage('orders_customer',['customer_id'],['id'],'customers');
  if(request.query.section==='columns')return columnPage(['customer_id']);
  if(request.query.section==='indexes')return page([]);
  return page([]);
 }};
 const root={schema:'public',table:'orders',kind:'table'};
 const result=await expandRelationNodes({sessionId:'s',sessionGeneration:'g'},[root],{current:()=>true,lookup});
 assert.equal(result.graph.nodes.length,2);
 assert.deepEqual(result.graph.expanded,[relationNodeId(root)]);
 assert.ok(calls.every(call=>!call.startsWith('objects:')));
 const merged=mergeRelationGraph({nodes:[root],edges:[],status:'complete',note:null},result.graph);
 assert.equal(merged.nodes.length,2);
 assert.equal(merged.edges.length,1);
 assert.deepEqual(merged.expanded,[relationNodeId(root)]);
});

test('layout is deterministic and bounded for cyclic graphs', () => {
  const a={schema:'public',table:'a',kind:'table'};
  const b={schema:'public',table:'b',kind:'table'};
  const edge={key:'k',from:a,to:b,foreignKey:{name:'fk',columns:['id'],targetSchema:'public',targetTable:'b',targetColumns:['id'],validated:true}};
  const first=layoutRelationGraph({nodes:[a,b],edges:[edge,{...edge,key:'x',from:b,to:a}]});
  const second=layoutRelationGraph({nodes:[a,b],edges:[edge,{...edge,key:'x',from:b,to:a}]});
  assert.deepEqual([...first.positions],[...second.positions]);
  assert.ok(first.width>0&&first.height>0);
});

test('layout stops when its generation aborts so a switch cannot publish old geometry',()=>{
 const a={schema:'public',table:'a',kind:'table'};
 const b={schema:'public',table:'b',kind:'table'};
 const controller=new AbortController();controller.abort();
 assert.throws(()=>layoutRelationGraph({nodes:[a,b],edges:[]},controller.signal),{name:'AbortError'});
});

test('JOIN preview includes every composite pair and avoids aliases', () => {
  const from={schema:'public',table:'orders',kind:'table'};
  const to={schema:'sales',table:'parent',kind:'table'};
  const foreignKey={name:'fk',columns:['a','b'],targetSchema:'sales',targetTable:'parent',targetColumns:['x','y'],validated:true};
  const preview=joinPreview({from,to,foreignKey},'postgres',new Set(['orders']));
  assert.equal(preview.ok,true);
  assert.match(preview.value.sql,/"public"\."orders" AS orders2/);
  assert.match(preview.value.sql,/"sales"\."parent" AS parent/);
  assert.match(preview.value.sql,/orders2\."a" = parent\."x" AND orders2\."b" = parent\."y"/);
  assert.equal(joinPreview({from,to,foreignKey:{...foreignKey,targetColumns:['x']}},'postgres').ok,false);
});

test('JOIN preview quotes per engine and preserves cross-schema composite pairs', () => {
  const from={schema:'shop',table:'order-items',kind:'table'};
  const to={schema:'crm',table:'customer',kind:'table'};
  const foreignKey={name:'fk',columns:['tenant`id','line"no'],targetSchema:'crm',targetTable:'customer',targetColumns:['tenant`id','customer"id'],validated:true};
  const mysql=joinPreview({from,to,foreignKey},'mariadb');
  assert.equal(mysql.ok,true);
  assert.match(mysql.value.sql,/`shop`\.`order-items` AS order_items/);
  assert.match(mysql.value.sql,/`crm`\.`customer` AS customer/);
  assert.match(mysql.value.sql,/order_items\.`tenant``id` = customer\.`tenant``id` AND order_items\.`line"no` = customer\.`customer"id`/);
  const postgres=joinPreview({from,to,foreignKey},'postgres');
  assert.equal(postgres.ok,true);
  assert.match(postgres.value.sql,/"shop"\."order-items" AS order_items/);
  assert.match(postgres.value.sql,/order_items\."tenant`id" = customer\."tenant`id"/);
  assert.match(postgres.value.sql,/order_items\."line""no" = customer\."customer""id"/);
});

test('JOIN preview never reuses the target table or a caller alias', () => {
  const from={schema:null,table:'parent',kind:'table'};
  const to={schema:null,table:'parent_join',kind:'table'};
  const foreignKey={name:'fk',columns:['id'],targetSchema:null,targetTable:'parent_join',targetColumns:['parent_id'],validated:true};
  const preview=joinPreview({from,to,foreignKey},'sqlite',new Set(['parent','parent_join']));
  assert.equal(preview.ok,true);
  const aliases=Object.values(preview.value.aliases);
  assert.equal(new Set(aliases).size,2);
  assert.notEqual(aliases[0],aliases[1]);
  assert.match(preview.value.sql,/AS parent2/);
  assert.match(preview.value.sql,/AS parent_join2/);
  assert.match(preview.value.sql,/parent2\."id" = parent_join2\."parent_id"/);
});

test('associated row filter binds complete keys and rejects null or wrong origin', () => {
  const from={schema:'public',table:'orders',kind:'table'};
  const to={schema:'public',table:'customers',kind:'table'};
  const foreignKey={name:'fk',columns:['a','b'],targetSchema:'public',targetTable:'customers',targetColumns:['x','y'],validated:true};
  const ok=associatedRowFilter({from,to,foreignKey},from,['1','2']);
  assert.equal(ok.ok,true);
  assert.deepEqual(ok.value.params,['1','2']);
  assert.deepEqual(ok.value.filters,[{column:'x',value:'1'},{column:'y',value:'2'}]);
  assert.equal(associatedRowFilter({from,to,foreignKey},from,['1',null]).ok,false);
  assert.equal(associatedRowFilter({from,to,foreignKey},{schema:'other',table:'orders',kind:'table'},['1','2']).ok,false);
});

test('structure grouping keeps composite key order', () => {
  const structure=catalogStructure(columnPage(['a','b']),page([]),fkPage('fk',['a','b'],['x','y']),page([]),true);
  assert.deepEqual(structure.foreignKeys[0].columns,['a','b']);
  assert.deepEqual(structure.foreignKeys[0].targetColumns,['x','y']);
});

test('result rows require exact complete origin values for an associated-row jump',()=>{
 const fk={columns:['customer_id','tenant_id']};
 const columns=[
  {origin:{schema:'public',table:'orders',column:'customer_id'}},
  {origin:{schema:'public',table:'orders',column:'tenant_id'}},
  {origin:null},
 ];
 const row=[{value:'7',isNull:false,truncated:false},{value:'9',isNull:false,truncated:false},{value:'x',isNull:false,truncated:false}];
 const ok=resultForeignKeyValues(columns,row,fk,'public');
 assert.equal(ok.ok,true);
 assert.deepEqual(ok.values,['7','9']);
 assert.equal(ok.origin.table,'orders');
 assert.equal(resultForeignKeyValues(columns,[row[0],{...row[1],isNull:true},row[2]],fk,'public').ok,false);
 assert.equal(resultForeignKeyValues(columns,[row[0],{...row[1],truncated:true},row[2]],fk,'public').ok,false);
 assert.equal(resultForeignKeyValues([columns[0],{origin:null},columns[2]],row,fk,'public').ok,false);
 assert.equal(resultForeignKeyValues([columns[0],{origin:{schema:'public',table:'other',column:'tenant_id'}},columns[2]],row,fk,'public').ok,false);
});
