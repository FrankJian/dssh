import type {DatabaseCatalogPage, DatabaseCatalogQuery, DatabaseCatalogStatus} from '../models/databaseCatalog.ts';
import type {DatabaseBrowseFilterOp} from '../models/databaseBrowse.ts';

export type CatalogLoadState =
  | {kind:'idle'}
  | {kind:'loading'}
  | {kind:'ready';page:DatabaseCatalogPage}
  | {kind:'error';message:string};

export interface CatalogObject {name:string; kind:string}
export interface CatalogColumn {name:string; ordinal:string; type:string; notNull:boolean; defaultValue:string|null; primaryPosition:number; generated:boolean}
export interface CatalogIndex {name:string; columns:string[]; unique:boolean; primary:boolean; partial:boolean; definition:string|null}
export interface CatalogForeignKey {name:string; columns:string[]; targetSchema:string; targetTable:string; targetColumns:string[]; validated:boolean|null}
export interface CatalogStructure {
  status:DatabaseCatalogStatus;
  note:string|null;
  columns:CatalogColumn[];
  primaryKey:string[];
  indexes:CatalogIndex[];
  foreignKeys:CatalogForeignKey[];
  ddl:string|null;
}

const text=(cell:{text:string|null;truncated:boolean}|undefined)=>cell&&!cell.truncated?cell.text:null;
const looseText=(cell:{text:string|null;truncated:boolean}|undefined)=>cell?cell.text:null;
const truthy=(cell:{text:string|null;truncated:boolean}|undefined)=>text(cell)?.toLowerCase()==='true'||text(cell)==='1';

export function catalogHeadings(query:Pick<DatabaseCatalogQuery,'section'>):string[] {
  switch(query.section){
    case 'databases':case 'schemas':return ['名称'];
    case 'objects':return ['名称','类型'];
    case 'columns':return ['列','序号','类型','非空','默认值','主键位置','生成/隐藏'];
    case 'indexes':return ['索引','列','唯一','主键','部分','定义'];
    case 'foreignKeys':return ['约束','列','目标 schema','目标表','目标列','已验证'];
    case 'ddl':return ['对象','类型','定义'];
  }
}

export function catalogObjects(page:DatabaseCatalogPage):CatalogObject[] {
  return page.rows.flatMap(row=>{const name=text(row[0]);return name===null?[]:[{name,kind:text(row[1])??'table'}];});
}

/** Merge column/index/foreign-key pages; composite keys stay in position order. */
export function catalogStructure(columns:DatabaseCatalogPage|null,indexes:DatabaseCatalogPage|null,foreignKeys:DatabaseCatalogPage|null,ddl:DatabaseCatalogPage|null,primaryWanted:boolean):CatalogStructure {
  const pages=[columns,indexes,foreignKeys,ddl].filter((page):page is DatabaseCatalogPage=>!!page);
  const rank=(status:DatabaseCatalogStatus)=>['complete','truncated','unsupported','unavailable','permissionRequired'].indexOf(status);
  // An unsupported optional section (such as PostgreSQL DDL) must not hide
  // readable columns, indexes or foreign keys, so it is not a global failure.
  const significant=pages.filter(page=>page.status!=='unsupported');
  const status=significant.length?significant.reduce((worst,page)=>rank(page.status)>rank(worst)?page.status:worst,significant[0].status):pages.length?'unsupported':'unavailable';
  const note=pages.map(page=>page.note).find((value):value is string=>!!value)??null;
  const ordered=(page:DatabaseCatalogPage|null,sortColumn:number)=>(page?.rows??[]).map((row,index)=>({row,index})).sort((a,b)=>{const left=Number(text(a.row[sortColumn])??a.index),right=Number(text(b.row[sortColumn])??b.index);return left-right||a.index-b.index;}).map(item=>item.row);
  const columnRows=ordered(columns,1);
  const cols:CatalogColumn[]=columnRows.flatMap(row=>{const name=text(row[0]);if(name===null)return[];return [{name,ordinal:text(row[1])??'',type:looseText(row[2])??'',notNull:truthy(row[3]),defaultValue:text(row[4]),primaryPosition:Number(text(row[5])??'0'),generated:truthy(row[6])}];});
  // Index rows are one key column each; group by (index, definition) and keep
  // the backend's column order. MySQL/MariaDB append expression/visibility.
  const grouped=new Map<string,CatalogIndex>();
  for(const row of ordered(indexes,4)){
    const name=text(row[0]);if(name===null)continue;
    // index_name,is_unique,is_primary,is_valid,position,column_name,...
    const column=text(row[5]);
    const existing=grouped.get(name)??{name,columns:[],unique:truthy(row[1]),primary:truthy(row[2]),partial:false,definition:null};
    if(column!==null)existing.columns.push(column);
    // PostgreSQL predicate and definition land in the last two columns;
    // MySQL/MariaDB expose visibility/expression in the trailing columns.
    const definition=text(row[row.length-2])??text(row[row.length-1]);
    if(definition&&/^CREATE /.test(definition))existing.definition=definition;
    if(existing.definition && /WHERE/i.test(existing.definition))existing.partial=true;
    grouped.set(name,existing);
  }
  const fkGrouped=new Map<string,CatalogForeignKey>();
  for(const row of ordered(foreignKeys,1)){
    const name=text(row[0]);const targetTable=text(row[4]);if(name===null||targetTable===null)continue;
    const existing=fkGrouped.get(name)??{name,columns:[],targetSchema:text(row[3])??'',targetTable,targetColumns:[],validated:row[6]?truthy(row[6]):null};
    const column=text(row[2]),target=text(row[5]);
    if(column!==null)existing.columns.push(column);
    if(target!==null)existing.targetColumns.push(target);
    fkGrouped.set(name,existing);
  }
  const indexList=[...grouped.values()];
  const primaryKey=cols
    .filter(column=>primaryWanted && column.primaryPosition>0)
    .sort((a,b)=>a.primaryPosition-b.primaryPosition)
    .map(column=>column.name);
  const ddlRow=ddl?.rows[0];
  const ddlText=ddlRow?text(ddlRow[ddlRow.length-1])??null:null;
  return {status,note,columns:cols,primaryKey,indexes:indexList,foreignKeys:[...fkGrouped.values()],ddl:ddlText};
}

/** Turns a column/primary-key selection into an explicit, bounded browse request. */
export function browseRequestFromStructure(structure:Pick<CatalogStructure,'columns'|'primaryKey'>,selected:string[]):{ok:true;columns:string[];sorts:{column:string;direction:'asc'|'desc';nulls:'first'|'last'}[]}|{ok:false;message:string} {
  const names=new Set(structure.columns.map(column=>column.name));
  const columns=[...new Set(selected)].filter(name=>names.has(name));
  if(!columns.length)return {ok:false,message:'请选择至少一列用于表浏览。'};
  if(columns.length>512)return {ok:false,message:'表浏览最多选择 512 列。'};
  const key=structure.primaryKey.filter(name=>names.has(name));
  return {ok:true,columns,sorts:(key.length?key:columns).slice(0,8).map(column=>({column,direction:'asc' as const,nulls:'last' as const}))};
}

export interface BrowseFilterDraft {column:string;op:DatabaseBrowseFilterOp;value:string}
export interface BrowseSortDraft {column:string;direction:'asc'|'desc';nulls:'first'|'last'}

/**
 * Builds the browse request without inventing punctuation or SQL. Filters keep
 * the user's literal text, sort columns must be selected, and the primary key
 * provides a deterministic keyset order when no explicit sort is supplied.
 */
export function browseRequestFromDrafts(
  structure:Pick<CatalogStructure,'columns'|'primaryKey'>,
  drafts:{columns:string[];filters:BrowseFilterDraft[];sorts:BrowseSortDraft[]},
):{ok:true;columns:string[];filters:{column:string;op:DatabaseBrowseFilterOp;value:string|null}[];sorts:BrowseSortDraft[]}|{ok:false;message:string} {
  const names=new Set(structure.columns.map(column=>column.name));
  const columns=[...new Set(drafts.columns)].filter(name=>names.has(name));
  if(!columns.length)return {ok:false,message:'请选择至少一列用于表浏览。'};
  if(columns.length>512)return {ok:false,message:'表浏览最多选择 512 列。'};
  const filters:{column:string;op:DatabaseBrowseFilterOp;value:string|null}[]=[];
  for(const filter of drafts.filters){
    if(!names.has(filter.column))return {ok:false,message:'过滤列不属于当前表结构。'};
    const needsValue=filter.op!=='isNull'&&filter.op!=='isNotNull';
    if(needsValue&&!filter.value.length)return {ok:false,message:'请填写过滤值或改用空值判断。'};
    if(filter.value.length>4096||filter.value.includes('\0'))return {ok:false,message:'过滤值超过 4 KiB 或包含不允许的字符。'};
    filters.push({column:filter.column,op:filter.op,value:needsValue?filter.value:null});
  }
  if(filters.length>64)return {ok:false,message:'表浏览最多 64 个过滤条件。'};
  const uniqueSorts:BrowseSortDraft[]=[];
  const seen=new Set<string>();
  for(const sort of drafts.sorts){
    if(!names.has(sort.column))return {ok:false,message:'排序列不属于当前表结构。'};
    if(seen.has(sort.column))continue;
    seen.add(sort.column);
    uniqueSorts.push({column:sort.column,direction:sort.direction==='desc'?'desc':'asc',nulls:sort.nulls==='first'?'first':'last'});
  }
  const fallback=browseRequestFromStructure(structure,columns);
  const sorted=uniqueSorts.length?uniqueSorts:fallback.ok?fallback.sorts:[];
  if(!sorted.length)return {ok:false,message:'请至少选择一个排序列。'};
  if(sorted.length>8)return {ok:false,message:'表浏览最多 8 个排序列。'};
  return {ok:true,columns,filters,sorts:sorted};
}
