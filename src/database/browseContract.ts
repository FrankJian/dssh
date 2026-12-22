import type {DatabaseBrowsePage,DatabaseBrowseRequest} from '../models/databaseBrowse.ts';
import type {DatabaseCatalogCell} from '../models/databaseCatalog.ts';

function object(value:unknown,keys:string[]):value is Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const actual=Object.keys(value);
  return actual.length===keys.length&&keys.every(key=>key in value);
}
function nullable(value:unknown,max:number){return value===null||(typeof value==='string'&&value.length<=max);}
function cell(value:unknown):value is DatabaseCatalogCell{
  return object(value,['text','truncated'])&&nullable(value.text,4096)&&typeof value.truncated==='boolean';
}
export function parseDatabaseBrowseRequest(value:unknown):DatabaseBrowseRequest{
  const fields=['target','schema','table','columns','filters','sorts','after','offset','limit','count'];
  if(!(object(value,fields)||object(value,[...fields,'countOnly'])))throw new Error('表浏览请求无效。');
  if('countOnly' in value&&(typeof value.countOnly!=='boolean'||value.countOnly&&(!value.count||value.after!==null||value.offset!==0)))throw new Error('表浏览计数请求无效。');
  const target=value.target as Record<string,unknown>|undefined;
  if(!object(target,['sessionId','sessionGeneration'])||typeof target.sessionId!=='string'||typeof target.sessionGeneration!=='string')throw new Error('表浏览目标无效。');
  if(!nullable(value.schema,1024)||typeof value.table!=='string'||!value.table||value.table.length>1024)throw new Error('表浏览对象无效。');
  const columns=value.columns;
  if(!Array.isArray(columns)||!columns.length||columns.length>512||!columns.every(name=>typeof name==='string'&&name.length>0&&name.length<=1024)||new Set(columns).size!==columns.length)throw new Error('表浏览列选择无效。');
  const filters=value.filters;
  if(!Array.isArray(filters)||filters.length>64||!filters.every(filter=>object(filter,['column','op','value'])&&typeof filter.column==='string'&&['eq','ne','lt','lte','gt','gte','contains','isNull','isNotNull'].includes(String(filter.op))&&(filter.op==='isNull'||filter.op==='isNotNull'?filter.value===null:typeof filter.value==='string'&&filter.value.length<=4096)))throw new Error('表浏览过滤条件无效。');
  const sorts=value.sorts;
  if(!Array.isArray(sorts)||sorts.length>8||!sorts.every(sort=>object(sort,['column','direction','nulls'])&&typeof sort.column==='string'&&(sort.direction==='asc'||sort.direction==='desc')&&(sort.nulls==='first'||sort.nulls==='last'))||new Set(sorts.map(sort=>sort.column)).size!==sorts.length||!sorts.length&&value.after!==null)throw new Error('表浏览排序无效。');
  const after=value.after;
  if(after!==null&&(!Array.isArray(after)||after.length!==sorts.length||!after.every(entry=>nullable(entry,4096))))throw new Error('表浏览游标无效。');
  if(typeof value.offset!=='number'||!Number.isInteger(value.offset)||value.offset<0||value.offset>10_000||typeof value.limit!=='number'||!Number.isInteger(value.limit)||value.limit<1||value.limit>500||typeof value.count!=='boolean')throw new Error('表浏览分页范围无效。');
  return value as unknown as DatabaseBrowseRequest;
}
export function parseDatabaseBrowsePage(value:unknown):DatabaseBrowsePage{
  // `next` is a keyset cursor whose length equals the sort list (1–8), not the
  // selected column count; comparing it to the columns rejects valid pages
  // whenever the view does not select every sort column.
  if(!(object(value,['mode','offset','columns','rows','hasMore','next','count','live','note'])||object(value,['mode','offset','columns','rows','hasMore','next','count','live','note','statements']))||(value.mode!=='keyset'&&value.mode!=='offset')||!Number.isInteger(value.offset)||(value.offset as number)<0||!Array.isArray(value.columns)||value.columns.length>512||!value.columns.every(name=>typeof name==='string'&&name.length<=1024)||!Array.isArray(value.rows)||value.rows.length>500||!value.rows.every(row=>Array.isArray(row)&&row.length===(value.columns as unknown[]).length&&row.every(cell))||typeof value.hasMore!=='boolean'||!(value.next===null||(Array.isArray(value.next)&&value.next.length>=1&&value.next.length<=8&&value.next.every(entry=>nullable(entry,4096))))||!nullable(value.count,64)||(value.count!==null&&!/^\d+$/.test(value.count as string))||value.live!==true||!nullable(value.note,4096))throw new Error('表浏览响应无效或超过容量限制。');
  if('statements' in value&&(!Array.isArray(value.statements)||value.statements.length>2||!value.statements.every(statement=>object(statement,['sql','parameters'])&&typeof statement.sql==='string'&&statement.sql.length<=4*1024*1024&&Array.isArray(statement.parameters)&&statement.parameters.length<=256&&statement.parameters.every(parameter=>typeof parameter==='string'&&parameter.length<=4096))))throw new Error('表浏览执行记录无效。');
  return value as unknown as DatabaseBrowsePage;
}
