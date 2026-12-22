import type {DatabaseCatalogCell, DatabaseCatalogPage, DatabaseCatalogQuery, DatabaseCatalogStatus} from '../models/databaseCatalog.ts';
import type {DatabaseBrowseFilterOp} from '../models/databaseBrowse.ts';

export type CatalogLoadState =
  | {kind:'idle'}
  | {kind:'loading'}
  | {kind:'ready';page:DatabaseCatalogPage}
  | {kind:'error';message:string};

export interface CatalogObject {name:string; kind:string}
export interface CatalogColumn {
  name:string;
  ordinal:string;
  type:string;
  notNull:boolean;
  defaultValue:string|null;
  primaryPosition:number;
  generated:boolean;
  identity:string;
  extra:string;
  generation:string;
}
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
const cellAt=(row:DatabaseCatalogCell[],index:number)=>(index<0?undefined:row[index]);
/**
 * Header lookup with a positional fallback for old fixtures and responses
 * produced before the dialect plan exposed column names. Real pages always
 * take the header path, so the fallback never overrides a declared layout.
 */
const headerIndex=(page:DatabaseCatalogPage,...names:string[])=>{
  const wanted=new Set(names.map(name=>name.toLowerCase()));
  return page.columns.findIndex(name=>wanted.has(name.toLowerCase()));
};
const valueAt=(row:DatabaseCatalogCell[],page:DatabaseCatalogPage,...names:string[])=>cellAt(row,headerIndex(page,...names));
const looseAt=(row:DatabaseCatalogCell[],page:DatabaseCatalogPage,...names:string[])=>looseText(valueAt(row,page,...names));
const textAt=(row:DatabaseCatalogCell[],page:DatabaseCatalogPage,...names:string[])=>text(valueAt(row,page,...names));

/** Compact type caption used by the object tree. */
export function catalogColumnDetail(column:Pick<CatalogColumn,'type'|'defaultValue'|'identity'|'extra'|'generation'>):string {
  const extra=column.extra.toLowerCase();
  const identity=column.identity.toLowerCase();
  const type=extra.includes('auto_increment')?`${column.type} (auto increment)`:
    /(?:virtual|stored) generated/.test(extra)||identity==='a'||identity==='d'?`${column.type} (generated)`:
    column.type;
  const parts=[type];
  if(column.generation)parts.push(`AS ${column.generation}`);
  if(column.defaultValue!==null)parts.push(`= ${column.defaultValue}`);
  return parts.join(' ');
}

export function catalogHeadings(query:Pick<DatabaseCatalogQuery,'section'>):string[] {
  switch(query.section){
    case 'databases':case 'schemas':case 'collations':return ['名称'];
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

const mysqlInternalSchemas=new Set(['information_schema','mysql','performance_schema','sys','ndbinfo']);
const internalSchemas:Record<'mysql'|'mariadb'|'postgres',ReadonlySet<string>>={
  mysql:mysqlInternalSchemas,
  mariadb:mysqlInternalSchemas,
  postgres:new Set(['information_schema','pg_catalog']),
};

/** Prefer the configured business schema, falling back to a non-system one. */
export function defaultDatabaseSchema(engine:string,schemas:readonly string[],target:{database?:string;schema?:string|null}|null):string|null {
  const normalized=engine==='postgresql'?'postgres':engine;
  const configured=(normalized==='postgres'?target?.schema:normalized==='mysql'||normalized==='mariadb'?null:target?.database)?.trim();
  if(configured&&schemas.includes(configured))return configured;
  if(normalized==='postgres'&&schemas.includes('public'))return 'public';
  const system=internalSchemas[normalized as keyof typeof internalSchemas];
  return schemas.find(schema=>!system?.has(schema))??schemas[0]??null;
}

export function isInternalDatabaseSchema(engine:string,schema:string):boolean {
  const normalized=engine==='postgresql'?'postgres':engine;
  return normalized==='mysql'||normalized==='mariadb'||normalized==='postgres'?internalSchemas[normalized].has(schema):false;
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
  const ordered=(page:DatabaseCatalogPage|null,fallback:number|null=null,...names:string[])=>{
    if(!page||!page.columns.length)return (page?.rows??[]).map((row,index)=>({row,index})).sort((a,b)=>{
      const left=fallback===null?a.index:Number(text(cellAt(a.row,fallback))??a.index);
      const right=fallback===null?b.index:Number(text(cellAt(b.row,fallback))??b.index);
      return left-right||a.index-b.index;
    }).map(item=>item.row);
    const position=headerIndex(page,...names);
    return (page?.rows??[]).map((row,index)=>({row,index})).sort((a,b)=>{
      const left=position<0?a.index:Number(text(cellAt(a.row,position))??a.index);
      const right=position<0?b.index:Number(text(cellAt(b.row,position))??b.index);
      return left-right||a.index-b.index;
    }).map(item=>item.row);
  };
  const columnRows=columns?ordered(columns,1,'ordinal'):[];
  const cols:CatalogColumn[]=columnRows.flatMap(row=>{
    if(!columns)return[];
    const name=textAt(row,columns,'name')??text(cellAt(row,0));
    if(name===null)return[];
    const ordinalText=textAt(row,columns,'ordinal')??text(cellAt(row,1))??'';
    const nullable=textAt(row,columns,'nullable');
    const columnKey=(textAt(row,columns,'column_key')??'').toUpperCase();
    const pkText=textAt(row,columns,'primary_position','pk')??(columns.columns.length?null:text(cellAt(row,5)));
    const numericPk=pkText!==null&&/^\d+$/.test(pkText)?Number(pkText):0;
    const ordinal=Number(ordinalText);
    const primaryPosition=numericPk>0?numericPk:columnKey==='PRI'&&Number.isFinite(ordinal)?ordinal:0;
    const extra=looseAt(row,columns,'extra')??'';
    const identity=looseAt(row,columns,'identity')??'';
    const generation=looseAt(row,columns,'generated')??(columns.columns.length?null:looseAt(row,columns,'hidden')||null)??'';
    const hidden=Number(textAt(row,columns,'hidden')??(columns.columns.length?0:cellAt(row,6)?.text??0));
    return [{
      name,
      ordinal:ordinalText,
      type:looseAt(row,columns,'type')||looseText(cellAt(row,3))||'',
      notNull:nullable!==null?nullable.toLowerCase()==='no':truthy(valueAt(row,columns,'not_null','notnull'))||truthy(cellAt(row,3)),
      defaultValue:textAt(row,columns,'default_value')??text(cellAt(row,4)),
      primaryPosition,
      generated:!!generation||/(?:virtual|stored) generated/i.test(extra)||hidden>0,
      identity,
      extra,
      generation,
    }];
  });
  // Index rows contain one key column each. Header-based mapping keeps PG,
  // MySQL/MariaDB and SQLite catalog dialects from being misread as one shape.
  const grouped=new Map<string,CatalogIndex>();
  for(const row of ordered(indexes,4,'position','seq_in_index','seqno')){
    if(!indexes)continue;
    const name=textAt(row,indexes,'index_name','name')??text(cellAt(row,0));
    if(name===null)continue;
    const nonUnique=textAt(row,indexes,'non_unique');
    const unique=nonUnique!==null?!truthy(valueAt(row,indexes,'non_unique')):truthy(valueAt(row,indexes,'is_unique'));
    const origin=(textAt(row,indexes,'origin')??'').toLowerCase();
    const primary=truthy(valueAt(row,indexes,'is_primary'))||origin==='pk'||name.toUpperCase()==='PRIMARY';
    const column=textAt(row,indexes,'column_name')??textAt(row,indexes,'expression')??text(cellAt(row,5));
    const definition=textAt(row,indexes,'definition');
    const predicate=textAt(row,indexes,'predicate');
    const existing=grouped.get(name)??{name,columns:[],unique:unique||primary,primary,partial:!!textAt(row,indexes,'partial')||!!predicate,definition:null};
    if(column!==null&&!existing.columns.includes(column))existing.columns.push(column);
    if(definition&&/^CREATE /.test(definition))existing.definition=definition;
    if(predicate||(existing.definition&&/WHERE/i.test(existing.definition)))existing.partial=true;
    existing.unique=existing.unique||unique||primary;
    existing.primary=existing.primary||primary;
    grouped.set(name,existing);
  }
  const fkGrouped=new Map<string,CatalogForeignKey>();
  for(const row of ordered(foreignKeys,1,'position','ordinal_position','seq')){
    if(!foreignKeys)continue;
    const name=textAt(row,foreignKeys,'constraint_name','constraint_id','id')??text(cellAt(row,0));
    const targetTable=textAt(row,foreignKeys,'target_table','referenced_table_name')??text(cellAt(row,4));
    if(name===null||targetTable===null)continue;
    const validated=headerIndex(foreignKeys,'validated')<0?foreignKeys.columns.length?null:truthy(cellAt(row,6)):truthy(valueAt(row,foreignKeys,'validated'));
    const existing=fkGrouped.get(name)??{name,columns:[],targetSchema:textAt(row,foreignKeys,'target_schema','referenced_table_schema')??text(cellAt(row,3))??'',targetTable,targetColumns:[],validated};
    const column=textAt(row,foreignKeys,'column_name','from')??text(cellAt(row,2)),target=textAt(row,foreignKeys,'target_column','to')??text(cellAt(row,5));
    if(column!==null)existing.columns.push(column);
    if(target!==null)existing.targetColumns.push(target);
    fkGrouped.set(name,existing);
  }
  const indexList=[...grouped.values()];
  const columnPrimary=cols
    .filter(column=>primaryWanted && column.primaryPosition>0)
    .sort((a,b)=>a.primaryPosition-b.primaryPosition)
    .map(column=>column.name);
  const primaryIndex=indexList.find(index=>index.primary);
  const indexPrimary=indexes?.status==='complete'&&!indexes.next&&primaryIndex?.columns.length&&(!columnPrimary.length||primaryIndex.columns.length===columnPrimary.length)?primaryIndex.columns:null;
  const primaryKey=primaryWanted?(indexPrimary??columnPrimary):[];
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
  return {ok:true,columns,sorts:key.slice(0,8).map(column=>({column,direction:'asc' as const,nulls:'last' as const}))};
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
  if(sorted.length>8)return {ok:false,message:'表浏览最多 8 个排序列。'};
  return {ok:true,columns,filters,sorts:sorted};
}
