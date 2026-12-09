import {useEffect,useRef,useState} from 'react';
import {Button} from '../ui/Button';
import type {DatabaseQueryTarget,DatabaseSession} from '../models/database.ts';
import * as api from '../services/database.ts';
import {catalogStructure,type CatalogStructure} from './catalogView.ts';
import {DatabaseBrowsePanel} from './DatabaseBrowsePanel';
import {DatabaseRelationGraph} from './DatabaseRelationGraph';
import type {RelationEdge} from './relationGraph.ts';
import type {BrowseFilterDraft} from './catalogView.ts';

const statusLabels={complete:'完整',truncated:'已截断',permissionRequired:'权限不足',unsupported:'不支持',unavailable:'对象不可见'} as const;
export const OBJECT_DETAIL_STORAGE_KEY='dssh.database.objectDetail.v1';
export function readDetailOpen(storage:Pick<Storage,'getItem'>){try{return storage.getItem(OBJECT_DETAIL_STORAGE_KEY)==='open';}catch{return false;}}
export function writeDetailOpen(storage:Pick<Storage,'setItem'>,open:boolean){try{storage.setItem(OBJECT_DETAIL_STORAGE_KEY,open?'open':'closed');}catch{/* Optional preference; the detail stays usable. */}}

/**
 * A structure/table view that can live in a full workspace tab, not only a
 * modal. It reads through the same independent catalog connection and keeps
 * the bounded browse panel below the structure.
 */
export function DatabaseObjectDetail({session,engine,schema,table,onInsert,initialFilters,autoLoad=false,related=false,layoutScope="main",onOpenRelatedRow}:{session:DatabaseSession;engine:string;schema:string|null;table:string;onInsert:(sql:string)=>void;initialFilters?:BrowseFilterDraft[];autoLoad?:boolean;related?:boolean;layoutScope?:string;onOpenRelatedRow?:(schema:string|null,table:string,filters:BrowseFilterDraft[])=>void}){
 const target:DatabaseQueryTarget={sessionId:session.id,sessionGeneration:session.generation};
 const [structure,setStructure]=useState<CatalogStructure|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [graph,setGraph]=useState(false);
 const [detailOpen,setDetailOpen]=useState(()=>readDetailOpen(localStorage));
 const detailTrigger=useRef<HTMLButtonElement|null>(null);
 function toggleDetail(open:boolean){
  setDetailOpen(open);writeDetailOpen(localStorage,open);
  if(!open)requestAnimationFrame(()=>detailTrigger.current?.focus());
 }
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  let current=true;setLoading(true);setError('');setStructure(null);
  const section=(id:'columns'|'indexes'|'foreignKeys'|'ddl')=>api.getDatabaseCatalog({target,query:{section:id,schema,object:table,search:'',after:null,limit:200},refresh:true});
  void Promise.all([section('columns'),section('indexes'),section('foreignKeys'),section('ddl')]).then(([columns,indexes,foreignKeys,ddl])=>{
   if(!mounted.current||!current)return;
   setStructure(catalogStructure(columns,indexes,foreignKeys,ddl,true));
   void api.saveDatabaseBrowseState(session.profileId,schema,table).catch(()=>{});
  }).catch(reason=>{if(mounted.current&&current)setError(reason instanceof Error?reason.message:'无法读取表结构。');})
   .finally(()=>{if(mounted.current&&current)setLoading(false);});
  return()=>{current=false;};
 },[session.id,session.generation,schema,table]);
 function insertSelect(){if(!structure)return;const quote=(name:string)=>`"${name.replace(/"/g,'""')}"`;const scope=`${schema?`${quote(schema)}.`:''}${quote(table)}`;onInsert(`SELECT ${structure.columns.map(column=>quote(column.name)).join(', ')} FROM ${scope};`);}
 function graphOpenRows(edge:RelationEdge){
  // Opening rows from an edge selects the referenced table's key columns. The
  // caller decides whether to reuse this tab or open a related tab; we never
  // substitute a blank filter when a target view can be selected.
  setGraph(false);
  if(onOpenRelatedRow){
   onOpenRelatedRow(edge.to.schema,edge.to.table,edge.foreignKey.targetColumns.slice(0,8).map(column=>({column,op:'eq' as const,value:''})));
  }
 }
 return <section className="database-object-detail-workspace" aria-label={`${schema?`${schema}.`:''}${table} 结构`}>
  <header className="database-view-toolbar"><strong>{schema?`${schema}.`:''}{table}</strong><Button ref={detailTrigger} variant="ghost" aria-expanded={detailOpen} aria-controls="database-object-detail-drawer" disabled={!structure} onClick={()=>toggleDetail(!detailOpen)}>{detailOpen?"收起详情":"详情"}</Button><Button variant="ghost" disabled={!structure} onClick={()=>setGraph(true)}>关系图</Button><Button variant="primary" disabled={!structure?.columns.length} onClick={insertSelect}>插入 SELECT</Button></header>
  {error?<p className="database-error" role="alert">{error}</p>:null}
  {loading?<p className="database-muted" role="status">正在读取列、主键、索引与外键…</p>:null}
  <div className={detailOpen?"database-detail-layout is-open":"database-detail-layout"}>
   <div className="database-detail-main">
    {structure?<div className="database-object-structure"><div className="database-object-tablewrap"><table className="database-object-table" aria-label="列结构"><thead><tr><th>列</th><th>类型</th><th>非空</th><th>默认值</th><th>键</th></tr></thead><tbody>{structure.columns.map(column=><tr key={column.name}><td>{column.name}</td><td>{column.type}</td><td>{column.notNull?'是':'可空'}</td><td>{column.defaultValue??''}</td><td>{structure.primaryKey.includes(column.name)?'主键':column.generated?'生成':''}</td></tr>)}</tbody></table></div>
     <p className="database-muted">主键：{structure.primaryKey.join(', ')||'无'} · 索引 {structure.indexes.length} · 外键 {structure.foreignKeys.length} · {statusLabels[structure.status]}</p></div>:null}
    {structure?.columns.length?<DatabaseBrowsePanel target={target} schema={schema} table={table} structure={structure} initialFilters={initialFilters} related={related} autoLoad={autoLoad}/>:null}
   </div>
   {detailOpen?<aside id="database-object-detail-drawer" className="database-detail-drawer" aria-label="对象详情">
    <div className="database-detail-drawer__heading"><strong>索引、外键与 DDL</strong><Button variant="ghost" onClick={()=>toggleDetail(false)}>关闭详情</Button></div>
    {structure?<><h3>索引</h3>{structure.indexes.length?<table className="database-object-table" aria-label="索引详情"><thead><tr><th>索引</th><th>列</th><th>唯一</th><th>主键</th></tr></thead><tbody>{structure.indexes.map(index=><tr key={index.name}><td>{index.name}</td><td>{index.columns.join(', ')}</td><td>{index.unique?'是':'否'}</td><td>{index.primary?'是':'否'}</td></tr>)}</tbody></table>:<p className="database-muted">没有可读取的索引。</p>}
     <h3>外键</h3>{structure.foreignKeys.length?<table className="database-object-table" aria-label="外键详情"><thead><tr><th>约束</th><th>列</th><th>目标</th><th>目标列</th></tr></thead><tbody>{structure.foreignKeys.map(key=><tr key={key.name}><td>{key.name}</td><td>{key.columns.join(', ')}</td><td>{key.targetSchema}.{key.targetTable}</td><td>{key.targetColumns.join(', ')}</td></tr>)}</tbody></table>:<p className="database-muted">没有可读取的真实外键。</p>}
     <h3>DDL</h3><pre className="database-ddl" tabIndex={0}>{structure.ddl??`此引擎没有可保真读取的完整 DDL（${statusLabels[structure.status]}）。`}</pre></>:<p className="database-muted">正在读取结构…</p>}
   </aside>:null}
  </div>
  {graph?<DatabaseRelationGraph session={session} engine={engine} layoutScope={layoutScope} request={{schema,table,scopes:[schema??'main']}} onInsertJoin={sql=>{onInsert(sql);setGraph(false);}} onOpenRows={graphOpenRows} onClose={()=>setGraph(false)}/>:null}
 </section>;
}
