import {useEffect,useMemo,useRef,useState} from 'react';
import {Button} from '../ui/Button';
import {SelectMenu} from '../ui/SelectMenu';
import type {DatabaseBrowseFilterOp,DatabaseBrowsePage,DatabaseBrowseRequest} from '../models/databaseBrowse.ts';
import type {DatabaseQueryTarget} from '../models/database.ts';
import * as api from '../services/database.ts';
import {browseRequestFromDrafts,type BrowseFilterDraft,type BrowseSortDraft,type CatalogStructure} from './catalogView.ts';

const filterLabels:{value:DatabaseBrowseFilterOp;label:string}[]=[
 {value:'eq',label:'等于'},{value:'ne',label:'不等于'},{value:'lt',label:'小于'},{value:'lte',label:'小于等于'},
 {value:'gt',label:'大于'},{value:'gte',label:'大于等于'},{value:'contains',label:'包含'},
 {value:'isNull',label:'为空'},{value:'isNotNull',label:'不为空'},
];
const noValue=(op:DatabaseBrowseFilterOp)=>op==='isNull'||op==='isNotNull';

export function DatabaseBrowsePanel({target,schema,table,structure,initialFilters,related=false,autoLoad=false}:{target:DatabaseQueryTarget;schema:string|null;table:string;structure:CatalogStructure;initialFilters?:BrowseFilterDraft[];related?:boolean;autoLoad?:boolean}){
 const columnNames=useMemo(()=>structure.columns.map(column=>column.name),[structure]);
 // Select every column for the first browse; sorting still defaults to the
 // primary key so keyset paging stays deterministic.
 const [selected,setSelected]=useState<string[]>(()=>columnNames);
 const [filters,setFilters]=useState<BrowseFilterDraft[]>(initialFilters??[]);
 const [sorts,setSorts]=useState<BrowseSortDraft[]>([]);
 const [page,setPage]=useState<DatabaseBrowsePage|null>(null);
 const [,setRequest]=useState<DatabaseBrowseRequest|null>(null);
 const [cursor,setCursor]=useState<(string|null)[]|null>(null);
 const [offset,setOffset]=useState(0);
 const [busy,setBusy]=useState<'page'|'count'|null>(null);
 const [counting,setCounting]=useState(false);
 const [error,setError]=useState('');
 const [status,setStatus]=useState('');
 const browseId=useRef<string|null>(null);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;const id=browseId.current;if(id)void api.cancelDatabaseBrowse(target.sessionId,id).catch(()=>{});};},[target.sessionId]);
 const autoLoaded=useRef(false);
 const loadRef=useRef(load);
 loadRef.current=load;

 function toggleColumn(name:string,checked:boolean){
  setSelected(current=>checked?[...current,name]:current.filter(column=>column!==name));
  setSorts(current=>current.filter(sort=>checked||sort.column!==name));
  setFilters(current=>current.filter(filter=>checked||filter.column!==name));
 }
 function load(which:'page'|'count',nextCursor:(string|null)[]|null,nextOffset:number){
  const built=browseRequestFromDrafts(structure,{columns:selected,filters,sorts});
  if(!built.ok){setError(built.message);return;}
  const body:DatabaseBrowseRequest={target,schema,table,columns:built.columns,filters:built.filters,sorts:built.sorts,after:nextCursor,offset:nextOffset,limit:500,count:which==='count'};
  const id=which==='count'?crypto.randomUUID():undefined;
  browseId.current=id??null;
  setBusy(which);setCounting(which==='count');setError('');setStatus('');
  void api.browseDatabaseTable(body,id).then(result=>{
   if(!mounted.current)return;
   setPage(result);setRequest(body);setCursor(result.next);setOffset((result.offset??0)+(result.rows.length||0));
   // OFFSET pages have no keyset cursor but can still advance while another
   // row was observed; only `hasMore` decides whether "next" is truthful.
   setStatus(`${result.mode==='keyset'?'键集':'偏移'}分页 · ${result.rows.length} 行${result.count!==null?` · 共 ${result.count} 行`:''}${result.hasMore?' · 还有下一页':''}`);
  }).catch(reason=>{if(mounted.current)setError(reason instanceof Error?reason.message:'表浏览失败。');}).finally(()=>{if(mounted.current){setBusy(null);setCounting(false);browseId.current=null;}});
 }
 useEffect(()=>{
  if(!autoLoad||autoLoaded.current||!initialFilters?.length||!selected.length)return;
  autoLoaded.current=true;
  loadRef.current('page',null,0);
 },[autoLoad,initialFilters,selected.length]);
 async function cancelCount(){
  const id=browseId.current;
  if(!id)return;
  browseId.current=null;setStatus('正在取消计数…');
  try{await api.cancelDatabaseBrowse(target.sessionId,id);}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'无法取消计数。');}
  finally{if(mounted.current){setCounting(false);setBusy(null);setStatus('已取消计数；已显示页面不是一致快照。');}}
 }

 if(!columnNames.length)return <p className="database-muted">当前对象没有可浏览的列。</p>;
 return <div className="database-browse-panel" aria-label="表浏览">
  <fieldset className="database-browse-columns"><legend>浏览列（{selected.length}/{columnNames.length}）</legend>
   {columnNames.map(name=><label key={name}><input type="checkbox" checked={selected.includes(name)} onChange={event=>toggleColumn(name,event.target.checked)}/>{name}</label>)}
  </fieldset>
  <fieldset className="database-browse-filters"><legend>过滤条件（字面值，不拼接 SQL）</legend>
   {filters.map((filter,index)=><div className="database-browse-filter" key={index}>
    <SelectMenu ariaLabel={`过滤列 ${index+1}`} value={filter.column} disabled={!selected.length} onChange={value=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,column:value}:entry))} options={selected.map(name=>({value:name,label:name}))}/>
    <SelectMenu ariaLabel={`过滤操作 ${index+1}`} value={filter.op} onChange={value=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,op:value as DatabaseBrowseFilterOp,value:noValue(value as DatabaseBrowseFilterOp)?'':entry.value}:entry))} options={filterLabels}/>
    {noValue(filter.op)?null:<input aria-label={`过滤值 ${index+1}`} value={filter.value} maxLength={4096} placeholder="字面值" onChange={event=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,value:event.target.value}:entry))}/>}
    <Button variant="ghost" aria-label={`移除过滤 ${index+1}`} onClick={()=>setFilters(current=>current.filter((_,position)=>position!==index))}>移除</Button>
   </div>)}
   <Button disabled={!selected.length||filters.length>=64} onClick={()=>setFilters(current=>[...current,{column:selected[0],op:'eq',value:''}])}>添加过滤</Button>
  </fieldset>
  <fieldset className="database-browse-sorts"><legend>排序（无显式排序时按主键或所选列）</legend>
   {sorts.map((sort,index)=><div className="database-browse-sort" key={`${sort.column}:${index}`}>
    <SelectMenu ariaLabel={`排序列 ${index+1}`} value={sort.column} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,column:value}:entry))} options={selected.map(name=>({value:name,label:name}))}/>
    <SelectMenu ariaLabel={`排序方向 ${index+1}`} value={sort.direction} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,direction:value==='desc'?'desc':'asc'}:entry))} options={[{value:'asc',label:'升序'},{value:'desc',label:'降序'}]}/>
    <SelectMenu ariaLabel={`空值位置 ${index+1}`} value={sort.nulls} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,nulls:value==='first'?'first':'last'}:entry))} options={[{value:'last',label:'空值在后'},{value:'first',label:'空值在前'}]}/>
    <Button variant="ghost" aria-label={`移除排序 ${index+1}`} onClick={()=>setSorts(current=>current.filter((_,position)=>position!==index))}>移除</Button>
   </div>)}
   <Button disabled={!selected.length||sorts.length>=8} onClick={()=>setSorts(current=>current.some(sort=>sort.column===selected[0])?current:[...current,{column:selected[0],direction:'asc',nulls:'last'}])}>添加排序</Button>
  </fieldset>
  {error?<p className="database-error" role="alert">{error}</p>:null}
  <div className="database-browse-actions">
   {related?<span className="database-notice" role="status">关联行视图：按钮值全部通过参数绑定，不改变当前事务。</span>:null}
   <Button disabled={!selected.length||busy!==null} onClick={()=>load('page',null,0)}>{related?'读取关联行':'浏览前 500 行'}</Button>
   <Button disabled={!selected.length||!page?.hasMore||busy!==null} onClick={()=>{if(!page)return;load('page',page.mode==='keyset'?cursor:null,offset);}}>加载下一页</Button>
   {counting?<Button onClick={()=>void cancelCount()}>取消计数</Button>:<Button disabled={!selected.length||busy!==null} onClick={()=>load('count',null,0)}>显式计数</Button>}
   {status?<span role="status">{status}</span>:null}
  </div>
  {page?<div className="database-browse-preview" aria-label="表浏览预览"><p className="database-muted">{page.note}</p>
   <div className="database-object-scroll"><table className="database-object-table"><thead><tr>{page.columns.map(column=><th key={column}>{column}</th>)}</tr></thead><tbody>{page.rows.slice(0,50).map((row,index)=><tr key={index}>{row.map((cell,columnIndex)=><td key={columnIndex}>{cell.text===null?'NULL':`${cell.text}${cell.truncated?'…':''}`}</td>)}</tr>)}</tbody></table></div>
   {page.rows.length>50?<p className="database-muted">预览仅显示前 50 行；导出与完整翻页按受限范围执行。</p>:null}
  </div>:null}
 </div>;
}
