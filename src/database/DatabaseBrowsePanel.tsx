import {useGridEditing,type GridEditingStore} from './useGridEditing';
import type {DatabaseColumn} from '../models/database';
import {reserveDatabasePage,releaseDatabasePage,touchDatabasePage} from './resultStore';
import {IconButton} from '../ui/IconButton';
import {Dialog} from '../ui/Dialog';
import {Icon} from '../ui/Icon';
import {DatabaseBrowseGrid} from './DatabaseBrowseGrid';
import {DatabaseExportDialog} from './DatabaseExportDialog';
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

export function DatabaseBrowsePanel({target,schema,table,structure,initialFilters,related=false,autoLoad=false,compact=false,onExecuted,onEvicted,active=true,onStructure,onSelectSql,editing}:{target:DatabaseQueryTarget;schema:string|null;table:string;structure:CatalogStructure;initialFilters?:BrowseFilterDraft[];related?:boolean;autoLoad?:boolean;compact?:boolean;onExecuted?:(page:DatabaseBrowsePage)=>void;active?:boolean;onEvicted?:()=>void;onStructure?:()=>void;onSelectSql?:()=>void;editing?:{engine:string;enabled:boolean;onPendingChange(count:number,busy:boolean):void}}){
 const [options,setOptions]=useState(false);
 const [filterColumn,setFilterColumn]=useState<string|null>(null);
 const [columnOp,setColumnOp]=useState<DatabaseBrowseFilterOp>('eq');
 const [columnValue,setColumnValue]=useState('');
 const [columnError,setColumnError]=useState('');
 const [exporting,setExporting]=useState(false);
 const executedCallback=useRef(onExecuted);executedCallback.current=onExecuted;
 const evictedCallback=useRef(onEvicted);evictedCallback.current=onEvicted;
 const columnNames=useMemo(()=>structure.columns.map(column=>column.name),[structure]);
 // Select every column for the first browse; sorting still defaults to the
 // primary key so keyset paging stays deterministic.
 const [selected,setSelected]=useState<string[]>(()=>columnNames);
 const [filters,setFilters]=useState<BrowseFilterDraft[]>(initialFilters??[]);
 const [sorts,setSorts]=useState<BrowseSortDraft[]>([]);
 const [page,setPage]=useState<DatabaseBrowsePage|null>(null);
 const [request,setRequest]=useState<DatabaseBrowseRequest|null>(null);
 const [cursor,setCursor]=useState<(string|null)[]|null>(null);
 const [offset,setOffset]=useState(0);
 const [pageIndex,setPageIndex]=useState(0);
 const [totalCount,setTotalCount]=useState<string|null>(null);
 const [countRevision,setCountRevision]=useState(0);
 const [backgroundCount,setBackgroundCount]=useState<'loading'|'failed'|null>(null);
 const [pageStarts,setPageStarts]=useState<{cursor:(string|null)[]|null;offset:number}[]>([{cursor:null,offset:0}]);
 const [busy,setBusy]=useState<'page'|'count'|null>(null);
 const [counting,setCounting]=useState(false);
 const [error,setError]=useState('');
 const [status,setStatus]=useState('');
 const [cursorAt,setCursorAt]=useState<number|null>(null);
 const cacheKey=useRef(Symbol('browse-page'));
 useEffect(()=>{if(active&&page)touchDatabasePage(cacheKey.current);},[active,page]);
 const browseId=useRef<string|null>(null);
 const mounted=useRef(true);const epoch=useRef(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;releaseDatabasePage(cacheKey.current);epoch.current++;const id=browseId.current;if(id)void api.cancelDatabaseBrowse(target.sessionId,id).catch(()=>{});};},[target.sessionId]);
 const autoLoaded=useRef(false);
 const loadRef=useRef(load);
 loadRef.current=load;

 function toggleColumn(name:string,checked:boolean){
  setSelected(current=>checked?[...current,name]:current.filter(column=>column!==name));
  setSorts(current=>current.filter(sort=>checked||sort.column!==name));
  setFilters(current=>current.filter(filter=>checked||filter.column!==name));
 }
 function load(which:'page'|'count',nextCursor:(string|null)[]|null,nextOffset:number,draftFilters=filters,draftSorts=sorts,destination=0,preserveTotal=false){
  if(which==='page'&&editGuard.current){setError('请先提交或还原表格更改，再刷新、翻页或筛选。');return;}
  const built=browseRequestFromDrafts(structure,{columns:selected,filters:draftFilters,sorts:draftSorts});
  if(!built.ok){setError(built.message);return;}
  const body:DatabaseBrowseRequest={target,schema,table,columns:built.columns,filters:built.filters,sorts:built.sorts,after:nextCursor,offset:nextCursor?0:nextOffset,limit:500,count:which==='count'};
  const version=++epoch.current;
  const id=which==='count'?crypto.randomUUID():undefined;
  browseId.current=id??null;
  setBusy(which);setCounting(which==='count');setError('');setStatus('');
  void api.browseDatabaseTable(body,id).then(result=>{
   if(!mounted.current||version!==epoch.current)return;
   const bytes=result.rows.reduce((sum,row)=>sum+row.reduce((sum,cell)=>sum+48+(cell.text?.length??0)*2,24),0)+JSON.stringify(result.statements??[]).length*2+result.columns.join('').length*2;
   if(!reserveDatabasePage(cacheKey.current,bytes,()=>{if(mounted.current){setPage(null);evictedCallback.current?.();setStatus('浏览缓存已淘汰，请刷新重新读取。');}})){setError('本页超过 16 MiB 缓存预算，请减少浏览列。');return;}
   executedCallback.current?.(result);setPage(result);setRequest(body);setCursor(result.next);setCursorAt(result.mode==='keyset'?nextOffset:result.offset??nextOffset);setOffset((result.mode==='keyset'?nextOffset:result.offset??nextOffset)+result.rows.length);
   setPageIndex(destination);
   if(which==='count')setTotalCount(result.count);
   else if(destination===0&&!preserveTotal){setTotalCount(result.hasMore?null:String(result.rows.length));setCountRevision(value=>value+1);}
   setPageStarts(previous=>destination===0?[{cursor:null,offset:0}]:[...previous.slice(0,destination),{cursor:nextCursor,offset:nextOffset}]);
   // OFFSET pages have no keyset cursor but can still advance while another
   // row was observed; only `hasMore` decides whether "next" is truthful.
   setStatus(`${result.mode==='keyset'?'键集':'偏移'}分页 · ${result.rows.length} 行${result.count!==null?` · 共 ${result.count} 行`:''}${result.hasMore?' · 还有下一页':''}`);
  }).catch(reason=>{if(mounted.current&&version===epoch.current)setError(reason instanceof Error?reason.message:'表浏览失败。');}).finally(()=>{if(mounted.current&&version===epoch.current){setBusy(null);setCounting(false);browseId.current=null;}});
 }
 useEffect(()=>{
  if(!autoLoad||autoLoaded.current||!selected.length)return;
  const frame=requestAnimationFrame(()=>{autoLoaded.current=true;loadRef.current('page',null,0);});
  return()=>cancelAnimationFrame(frame);
 },[autoLoad,initialFilters,selected.length]);
 async function cancelCount(){
  const id=browseId.current;
  if(!id)return;
  epoch.current++;browseId.current=null;setStatus('正在取消计数…');
  try{await api.cancelDatabaseBrowse(target.sessionId,id);}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'无法取消计数。');}
  finally{if(mounted.current){setCounting(false);setBusy(null);setStatus('已取消计数；已显示页面不是一致快照。');}}
 }

 const editStore=useMemo<GridEditingStore>(()=>{
  const columns:DatabaseColumn[]=(page?.columns??[]).map(name=>({name,typeName:structure.columns.find(c=>c.name===name)?.type??'',nullable:null,origin:{schema:schema??'',table,column:name}}));
  const cell=(_id:string,row:number,column:number)=>{const value=page?.rows[row]?.[column];return value?{value:value.text??'',isNull:value.text===null,truncated:value.truncated,binary:/blob|binary|bytea/i.test(columns[column]?.typeName??'')}:null;};
  return {submittedSql:null,terminal:{kind:'finished',outcome:'done',rowsRead:String(page?.rows.length??0),elapsedMicros:'0',truncation:null,transactionState:'idle',failure:null},sets:new Map([['page',{id:'page',columns,rows:page?.rows.length??0,blocks:[],evictedThrough:0}]]),cell,rowCells:(_id,row)=>page?.rows[row]?columns.map((_,index)=>cell('page',row,index)!):null};
 },[page,structure,schema,table]);
 const edits=useGridEditing(editStore,'page',active,editing?{...editing,target,enabled:editing.enabled&&busy===null&&!!page&&!!schema&&(page?.columns.length??0)<=200&&structure.status==='complete',source:{schema:schema??'',table},structure,onPendingChange:editing.onPendingChange,refresh:()=>{editGuard.current=false;const start=pageStarts[pageIndex];loadRef.current('page',start?.cursor??null,start?.offset??0,filters,sorts,pageIndex,false);}}:undefined);
 useEffect(()=>{if(page)edits.reset();},[page]);
 const editGuard=useRef(false);editGuard.current=edits.hasChanges||edits.busy||!!edits.editor;
 useEffect(()=>()=>editing?.onPendingChange(0,false),[]);
 const currentDraft=browseRequestFromDrafts(structure,{columns:selected,filters,sorts});
 const stale=!!request&&(!currentDraft.ok||JSON.stringify([currentDraft.columns,currentDraft.filters,currentDraft.sorts])!==JSON.stringify([request.columns,request.filters,request.sorts]));
 const countScope=request&&!(pageIndex===0&&page&&!page.hasMore)?JSON.stringify([request.target,request.schema,request.table,request.filters]):null;
 const countRequest=useRef(request);countRequest.current=request;
 useEffect(()=>{
  const source=countRequest.current;
  if(!compact||!active||!countScope||!source)return;
  let current=true;
  let id:string|null=null;
  setBackgroundCount('loading');
  const timer=setTimeout(()=>{
   id=crypto.randomUUID();
   void api.browseDatabaseTable({...source,columns:source.columns.slice(0,1),sorts:[],after:null,offset:0,limit:1,count:true,countOnly:true},id).then(result=>{
    if(current){setTotalCount(result.count);setBackgroundCount(result.count===null?'failed':null);}
   }).catch(()=>{if(current)setBackgroundCount('failed');});
  },350);
  return()=>{current=false;clearTimeout(timer);if(id)void api.cancelDatabaseBrowse(source.target.sessionId,id).catch(()=>{});};
 },[compact,active,countScope,countRevision]);
 const effectiveSorts=currentDraft.ok?currentDraft.sorts:request?.sorts??sorts;
 function sortBy(column:string,additive=false){
  if(editGuard.current){setError('请先提交或还原表格更改，再排序。');return;}
  const current=sorts.length?sorts:(currentDraft.ok?currentDraft.sorts:[]);
  const existing=current.find(sort=>sort.column===column);
  const base=additive?current:current.filter(sort=>sort.column===column);
  const next:BrowseSortDraft[]=!existing?[...base,{column,direction:'asc',nulls:'last'}]:existing.direction==='asc'?base.map(sort=>sort.column===column?{...sort,direction:'desc'}:sort):base.filter(sort=>sort.column!==column);
  const built=browseRequestFromDrafts(structure,{columns:selected,filters,sorts:next});
  if(!built.ok){setError(built.message);return;}
  setSorts(next);
  if(compact)load('page',null,0,filters,next);
 }
 function openColumnFilter(column:string){
  const filter=filters.find(entry=>entry.column===column);
  setFilterColumn(column);setColumnOp(filter?.op??'eq');setColumnValue(filter?.value??'');setColumnError('');
 }
 function applyColumnFilter(clear=false){
  if(!filterColumn)return;
  if(editGuard.current){setColumnError('请先提交或还原表格更改，再筛选。');return;}
  const next=filters.filter(filter=>filter.column!==filterColumn);
  if(!clear)next.push({column:filterColumn,op:columnOp,value:noValue(columnOp)?'':columnValue});
  const built=browseRequestFromDrafts(structure,{columns:selected,filters:next,sorts});
  if(!built.ok){setColumnError(built.message);return;}
  setFilters(next);setFilterColumn(null);load('page',null,0,next);
 }
 const filterLabel=(filter:BrowseFilterDraft)=>`${filter.column} ${filterLabels.find(option=>option.value===filter.op)?.label??filter.op}${noValue(filter.op)?'':` ${filter.value}`}`;
 const sortLabel=(sort:BrowseSortDraft)=>`${sort.column} ${sort.direction==='asc'?'升序':'降序'}`;
 if(!columnNames.length)return <p className="database-muted">当前对象没有可浏览的列。</p>;
 return <div className={`database-browse-panel${compact?" is-workbench":""}`} aria-label="表浏览">
  {edits.dialogs}
  {edits.error?<p role="alert" className="database-error">{edits.error}</p>:null}
  {compact?<><div className="database-table-actions" role="toolbar" aria-label="表数据操作">
   <IconButton label="刷新表数据" busy={busy==='page'} disabled={busy!==null} onClick={()=>load('page',null,0)}><Icon name="refresh"/></IconButton>
   {onStructure?<IconButton label="表结构" onClick={onStructure}><Icon name="columns"/></IconButton>:null}
   {onSelectSql?<IconButton label="生成 SELECT" onClick={onSelectSql}><Icon name="code"/></IconButton>:null}
   {editing?<><IconButton label="还原更改" disabled={!edits.hasChanges||edits.busy} onClick={()=>{edits.reset();setError('');}}><Icon name="undo"/></IconButton>
   <IconButton label="提交更改" disabled={!edits.hasChanges||!edits.enabled} onClick={()=>void edits.preview()}><Icon name="arrowUp"/></IconButton>
   {edits.rows.length?<span role="status">{edits.rows.length} 行待提交</span>:null}</>:null}
   <div className="database-table-actions__spacer"/>
   <IconButton label="导出本页" disabled={!page?.rows.length||busy!==null} onClick={()=>setExporting(true)}><Icon name="download"/></IconButton>
  </div>
  <div className="database-table-conditions">
   <button type="button" aria-label={`过滤与排序${filters.length?`，${filters.length} 个过滤条件`:''}`} aria-expanded={options} onClick={()=>setOptions(!options)}><Icon name="filter"/><span>{filters.length?filters.map(filter=>filterLabel(filter)).join(' AND '):'WHERE'}</span></button>
   <button type="button" aria-label="排序条件" aria-expanded={options} onClick={()=>setOptions(!options)}><Icon name="sort"/><span>{sorts.length?sorts.map(sort=>sortLabel(sort)).join(', '):'ORDER BY'}</span></button>
  </div></>:null}
  {!compact&&(filters.length||sorts.length)?<div className="database-browse-chips" aria-label="当前过滤与排序">
   {filters.map((filter,index)=><span className="database-browse-chip" key={`filter:${index}`}><span>{filterLabel(filter)}</span><button type="button" aria-label={`移除过滤 ${filterLabel(filter)}`} title="移除过滤" onClick={()=>setFilters(current=>current.filter((_,position)=>position!==index))}><Icon name="close" width="12" height="12"/></button></span>)}
   {sorts.map((sort,index)=><span className="database-browse-chip is-sort" key={`sort:${sort.column}`}><span>{sortLabel(sort)}</span><button type="button" aria-label={`移除排序 ${sortLabel(sort)}`} title="移除排序" onClick={()=>setSorts(current=>current.filter((_,position)=>position!==index))}><Icon name="close" width="12" height="12"/></button></span>)}
  </div>:null}
  <div className="database-browse-options" hidden={compact&&!options}>
  <fieldset disabled={busy!==null} className="database-browse-columns"><legend>浏览列（{selected.length}/{columnNames.length}）</legend>
   {columnNames.map(name=><label key={name}><input type="checkbox" checked={selected.includes(name)} onChange={event=>toggleColumn(name,event.target.checked)}/>{name}</label>)}
  </fieldset>
  <fieldset disabled={busy!==null} className="database-browse-filters"><legend>过滤条件</legend>
   {filters.map((filter,index)=><div className="database-browse-filter" key={index}>
    <SelectMenu ariaLabel={`过滤列 ${index+1}`} value={filter.column} disabled={!selected.length} onChange={value=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,column:value}:entry))} options={selected.map(name=>({value:name,label:name}))}/>
    <SelectMenu ariaLabel={`过滤操作 ${index+1}`} value={filter.op} onChange={value=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,op:value as DatabaseBrowseFilterOp,value:noValue(value as DatabaseBrowseFilterOp)?'':entry.value}:entry))} options={filterLabels}/>
    {noValue(filter.op)?null:<input aria-label={`过滤值 ${index+1}`} value={filter.value} maxLength={4096} placeholder="字面值" onChange={event=>setFilters(current=>current.map((entry,position)=>position===index?{...entry,value:event.target.value}:entry))}/>}
    <Button variant="ghost" aria-label={`移除过滤 ${index+1}`} onClick={()=>setFilters(current=>current.filter((_,position)=>position!==index))}>移除</Button>
   </div>)}
   <Button disabled={!selected.length||filters.length>=64} onClick={()=>setFilters(current=>[...current,{column:selected[0],op:'eq',value:''}])}>添加过滤</Button>
  </fieldset>
  <fieldset disabled={busy!==null} className="database-browse-sorts"><legend>排序</legend>
   {sorts.map((sort,index)=><div className="database-browse-sort" key={`${sort.column}:${index}`}>
    <SelectMenu ariaLabel={`排序列 ${index+1}`} value={sort.column} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,column:value}:entry))} options={selected.map(name=>({value:name,label:name}))}/>
    <SelectMenu ariaLabel={`排序方向 ${index+1}`} value={sort.direction} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,direction:value==='desc'?'desc':'asc'}:entry))} options={[{value:'asc',label:'升序'},{value:'desc',label:'降序'}]}/>
    <SelectMenu ariaLabel={`空值位置 ${index+1}`} value={sort.nulls} onChange={value=>setSorts(current=>current.map((entry,position)=>position===index?{...entry,nulls:value==='first'?'first':'last'}:entry))} options={[{value:'last',label:'空值在后'},{value:'first',label:'空值在前'}]}/>
    <Button variant="ghost" aria-label={`移除排序 ${index+1}`} onClick={()=>setSorts(current=>current.filter((_,position)=>position!==index))}>移除</Button>
   </div>)}
   <Button disabled={!selected.length||sorts.length>=8} onClick={()=>setSorts(current=>current.some(sort=>sort.column===selected[0])?current:[...current,{column:selected[0],direction:'asc',nulls:'last'}])}>添加排序</Button>
  </fieldset>
  </div>
  {error?<p className="database-error" role="alert">{error}</p>:null}
  <div className="database-browse-actions">
   {related?<span className="database-notice" role="status">关联行视图：值通过参数绑定，不改变当前事务。</span>:null}
   {compact?null:<Button aria-label={related?'读取关联行':'浏览前 500 行'} title={related?'读取关联行':'刷新前 500 行'} disabled={!selected.length||busy!==null} onClick={()=>load('page',null,0)}>{related?'读取关联行':'刷新前 500 行'}</Button>}
   <IconButton label="加载上一页" disabled={pageIndex===0||busy!==null||stale} onClick={()=>{const start=pageStarts[pageIndex-1];if(start)load('page',start.cursor,start.offset,filters,sorts,pageIndex-1,true);}}><Icon name="chevron-right" style={{transform:'rotate(180deg)'}}/></IconButton>
   <span aria-label="分页状态">第 {pageIndex+1} 页{totalCount!==null?` / 共 ${((BigInt(totalCount)+499n)/500n)||1n} 页 · 共 ${totalCount} 行`:page&&!page.hasMore?` / 共 ${pageIndex+1} 页`:backgroundCount==='failed'?' / 统计暂不可用':compact?' / 统计中…':' / 总页数待统计'}</span>
   {<IconButton label="加载下一页" disabled={!selected.length||!page?.hasMore||busy!==null||stale} onClick={()=>{if(!page)return;load('page',page.mode==='keyset'?cursor:null,offset,filters,sorts,pageIndex+1);}}><Icon name="chevron-right"/></IconButton>}
   {compact?null:counting?<Button onClick={()=>void cancelCount()}>取消计数</Button>:<Button aria-label="显式计数" title="统计总行数和页数" disabled={!selected.length||busy!==null} onClick={()=>load('count',null,0)}>统计页数</Button>}
   {status?<span className="database-browse-actions__status" role="status">{cursorAt!==null&&page?.mode==='offset'&&page.rows.length?`${cursorAt+1}–${cursorAt+page.rows.length} · `:''}{status}</span>:null}
  </div>
  {page?<div className="database-browse-preview" aria-label="表浏览预览"><p className="database-muted">{page.note}</p>
   <DatabaseBrowseGrid editing={editing?edits:undefined} page={page} active={active} sorts={effectiveSorts} draftSorts={currentDraft.ok?currentDraft.sorts:undefined} onSort={sortBy} onFilter={compact?openColumnFilter:undefined} disabled={busy!==null} filteredColumns={filters.map(filter=>filter.column)} primaryKey={structure.primaryKey} rowNumbers={compact} rowOffset={cursorAt??0}/>
  </div>:null}
  {filterColumn?<Dialog title={`筛选 · ${filterColumn}`} className="database-column-filter-dialog" onClose={()=>setFilterColumn(null)} footer={<><Button onClick={()=>applyColumnFilter(true)}>清除筛选</Button><Button variant="primary" onClick={()=>applyColumnFilter()}>应用</Button></>}>
   <form className="database-column-filter-form" onSubmit={event=>{event.preventDefault();applyColumnFilter();}}>
    <label>条件<SelectMenu ariaLabel="列筛选条件" value={columnOp} options={filterLabels} onChange={value=>setColumnOp(value as DatabaseBrowseFilterOp)}/></label>
    {!noValue(columnOp)?<label>值<input aria-label="列筛选值" autoFocus value={columnValue} maxLength={4096} onChange={event=>setColumnValue(event.target.value)}/></label>:null}
    {columnError?<p className="database-error" role="alert">{columnError}</p>:null}
   </form>
  </Dialog>:null}
  {active&&exporting&&page?<DatabaseExportDialog source={{columns:page.columns.map(name=>({name})),rows:page.rows.length,evictedThrough:0}} sourceLabel={`表 ${table} · 当前页`} rowsTruncated={false} pageTruncated={page.hasMore} valuesTruncated={page.rows.some(row=>row.some(cell=>cell.truncated))} cell={(row,column)=>{const cell=page.rows[row]?.[column];return cell?{value:cell.text??'',isNull:cell.text===null,truncated:cell.truncated,binary:false}:null;}} row={row=>page.rows[row]?.map(cell=>({value:cell.text??'',isNull:cell.text===null,truncated:cell.truncated,binary:false}))??null} onClose={()=>setExporting(false)}/>:null}
 </div>;
}
