import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Button} from '../ui/Button';
import {Dialog} from '../ui/Dialog';
import {SelectMenu} from '../ui/SelectMenu';
import type {DatabaseQueryTarget,DatabaseSession} from '../models/database';
import * as api from '../services/database';
import {catalogObjects,catalogStructure,type CatalogObject,type CatalogStructure} from './catalogView';
import {DatabaseBrowsePanel} from './DatabaseBrowsePanel';
import {DatabaseRelationGraph} from './DatabaseRelationGraph';
import type {RelationEdge} from './relationGraph';
import type {BrowseFilterDraft} from './catalogView';

const statusLabels={
 complete:'完整',truncated:'已截断',permissionRequired:'权限不足',unsupported:'不支持',unavailable:'对象不可见',
} as const;

export function DatabaseObjectBrowser({session,engine,onInsert,onClose,initial}:{session:DatabaseSession;engine:string;onInsert:(sql:string)=>void;onClose:()=>void;initial?:{schema:string|null;table:string}}){
 const target=useMemo<DatabaseQueryTarget>(()=>({sessionId:session.id,sessionGeneration:session.generation}),[session.id,session.generation]);
 const [schemas,setSchemas]=useState<string[]>([]);
 const [schema,setSchema]=useState<string|null>(null);
 const [search,setSearch]=useState('');
 const [objects,setObjects]=useState<CatalogObject[]>([]);
 const [loadedScope,setLoadedScope]=useState<string|null>(null);
 const [next,setNext]=useState<string|null>(null);
 const [selected,setSelected]=useState<CatalogObject|null>(null);
 const [structure,setStructure]=useState<CatalogStructure|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [note,setNote]=useState('');
 const [graph,setGraph]=useState(false);
 const [related,setRelated]=useState<{table:string;schema:string|null;filters:BrowseFilterDraft[]}|null>(null);
 const pendingRelated=useRef<{table:string;schema:string|null}|null>(null);
 const epoch=useRef(0);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++;};},[]);

 const initialApplied=useRef(false);
 useEffect(()=>{
  const current=++epoch.current;setLoading(true);setError('');
  void api.getDatabaseCatalog({target,query:{section:'schemas',schema:null,object:null,search:'',after:null,limit:200},refresh:false}).then(page=>{
   if(!mounted.current||current!==epoch.current)return;
   const names=catalogObjects(page).map(object=>object.name);
   setSchemas(names);setSchema(initial?.schema&&names.includes(initial.schema)?initial.schema:names[0]??null);
   if(page.status!=='complete')setNote(`${statusLabels[page.status]}${page.note?`：${page.note}`:''}`);
  }).catch(reason=>{if(mounted.current&&current===epoch.current)setError(reason instanceof Error?reason.message:'无法读取数据库结构。');})
   .finally(()=>{if(mounted.current&&current===epoch.current)setLoading(false);});
 },[initial?.schema]);

  const loadObjects=useCallback(async(cursor:string|null,append:boolean,term:string,scope:string|null)=>{
  if(!scope)return;
  const current=++epoch.current;setLoading(true);setError('');
  try{
   const page=await api.getDatabaseCatalog({target,query:{section:'objects',schema:scope,object:null,search:term,after:cursor,limit:100},refresh:!append});
   if(!mounted.current||current!==epoch.current)return;
   setObjects(previous=>append?[...previous,...catalogObjects(page)]:catalogObjects(page));
   setLoadedScope(scope);
   setNext(page.next);setNote(page.status==='complete'?'':`${statusLabels[page.status]}${page.note?`：${page.note}`:''}`);
   if(page.status==='permissionRequired')setError('当前账号没有读取此 schema 对象的权限。');
  }catch(reason){if(mounted.current&&current===epoch.current)setError(reason instanceof Error?reason.message:'无法读取对象目录。');}
  finally{if(mounted.current&&current===epoch.current)setLoading(false);}
 },[target]);
 useEffect(()=>{setSelected(null);setStructure(null);setObjects([]);setNext(null);void loadObjects(null,false,'',schema);},[loadObjects,schema]);

 const loadStructure=useCallback(async(object:CatalogObject)=>{
  const current=++epoch.current;setLoading(true);setError('');setStructure(null);
  const section=(id:'columns'|'indexes'|'foreignKeys'|'ddl')=>api.getDatabaseCatalog({target,query:{section:id,schema,object:object.name,search:'',after:null,limit:200},refresh:true});
  try{
   const [columns,indexes,foreignKeys,ddl]=await Promise.all([section('columns'),section('indexes'),section('foreignKeys'),section('ddl')]);
   if(!mounted.current||current!==epoch.current)return;
   setStructure(catalogStructure(columns,indexes,foreignKeys,ddl,true));
   void api.saveDatabaseBrowseState(session.profileId,schema,object.name).catch(()=>{});
  }catch(reason){if(mounted.current&&current===epoch.current)setError(reason instanceof Error?reason.message:'无法读取表结构。');}
  finally{if(mounted.current&&current===epoch.current)setLoading(false);}
 },[target,schema,session.profileId]);

 useEffect(()=>{
  if(!initial?.table||initial.schema!==schema||initialApplied.current||!objects.length)return;
  const object=objects.find(item=>item.name===initial.table);
  if(!object)return;
  initialApplied.current=true;
  setSelected(object);
  void loadStructure(object);
 },[objects,schema,initial?.table,initial?.schema,loadStructure]);

 useEffect(()=>{
  const wanted=pendingRelated.current;
  if(!wanted||wanted.schema!==schema||wanted.schema!==loadedScope||!objects.length)return;
  const object=objects.find(item=>item.name===wanted.table);
  if(!object)return;
  pendingRelated.current=null;
  setSelected(object);
  void loadStructure(object);
 },[objects,schema,loadedScope,loadStructure]);

 function insertSelect(){
  if(!structure||!selected)return;
  const quote=(name:string)=>`"${name.replace(/"/g,'""')}"`;
  const table=schema?`${quote(schema)}.${quote(selected.name)}`:quote(selected.name);
  onInsert(`SELECT ${structure.columns.map(column=>quote(column.name)).join(', ')} FROM ${table};`);
 }

 function openRelated(edge:RelationEdge,values?:ReadonlyArray<string>){
  const filters=edge.foreignKey.targetColumns.slice(0,8).map((column,index)=>({column,op:'eq' as const,value:values?.[index]??''}));
  setRelated({table:edge.to.table,schema:edge.to.schema,filters});
  setGraph(false);
  const targetSchema=edge.to.schema;
  const targetTable=edge.to.table;
  if(targetSchema!==schema){
   pendingRelated.current={schema:targetSchema,table:targetTable};
   setSchema(targetSchema);
  }
  else{
   const object=objects.find(item=>item.name===targetTable);
   if(object){setSelected(object);void loadStructure(object);}
  }
 }

 return <><Dialog title="数据库对象" className="database-object-dialog" onClose={onClose} footer={<><Button onClick={onClose}>关闭</Button>{selected?<><Button variant="ghost" disabled={!structure} onClick={()=>setGraph(true)}>关系图</Button><Button variant="primary" disabled={!structure?.columns.length} onClick={insertSelect}>插入 SELECT</Button></>:null}</>}>
  <div className="database-object-browser">
   <div className="database-object-toolbar">
    <SelectMenu ariaLabel="Schema" value={schema??''} onChange={setSchema} options={schemas.map(name=>({value:name,label:name}))} disabled={!schemas.length}/>
    <input type="search" aria-label="搜索对象" placeholder="搜索表或视图…" value={search} onChange={event=>setSearch(event.target.value)} onKeyDown={event=>{if(event.key==='Enter')void loadObjects(null,false,search,schema);}} maxLength={256}/>
    <Button disabled={loading||!schema} onClick={()=>void loadObjects(null,false,search,schema)}>刷新目录</Button>
   </div>
   {error?<p className="database-error" role="alert">{error}</p>:null}
   {note?<p className="database-warning" role="status">{note}</p>:null}
   <div className="database-object-body">
    <div className="database-object-list" aria-label="数据库对象">
     {objects.length?objects.map(object=><button type="button" key={`${object.kind}:${object.name}`} className={selected?.name===object.name?'is-selected':''} onClick={()=>{setSelected(object);void loadStructure(object);}}><span>{object.name}</span><small>{object.kind}</small></button>):<p className="database-muted">{loading?'正在读取对象…':'没有匹配的对象'}</p>}
     {next?<Button variant="ghost" disabled={loading} onClick={()=>void loadObjects(next,true,search,schema)}>加载更多对象</Button>:null}
    </div>
    <section className="database-object-detail" aria-label="对象结构">
     {!selected?<p className="database-muted">选择左侧对象以查看列、主键、索引、外键及可获得的 DDL。此读取使用独立只读连接，不改变当前事务或临时表。</p>:<>
      <h3>{selected.name}</h3>
      {related&&related.table===selected.name?<p className="database-notice" role="status">已从关系图定位关联表；请在下方浏览区填写键值并显式读取。</p>:null}
      {structure?<div className="database-object-structure"><div className="database-object-tablewrap"><table className="database-object-table" aria-label="列结构"><thead><tr><th>列</th><th>类型</th><th>非空</th><th>默认值</th><th>键</th></tr></thead><tbody>{structure.columns.length?structure.columns.map(column=><tr key={column.name}><td>{column.name}</td><td>{column.type}</td><td>{column.notNull?'是':'可空'}</td><td>{column.defaultValue??''}</td><td>{structure.primaryKey.includes(column.name)?'主键':column.generated?'生成':''}</td></tr>):<tr><td colSpan={5}>{statusLabels[structure.status]}{structure.note?`：${structure.note}`:''}</td></tr>}</tbody></table></div>
       <p className="database-muted">主键：{structure.primaryKey.length?structure.primaryKey.join(', '):'无'} · 索引 {structure.indexes.length} · 外键 {structure.foreignKeys.length}</p>
       {structure.indexes.length?<table className="database-object-table" aria-label="索引"><thead><tr><th>索引</th><th>列</th><th>唯一</th><th>主键</th></tr></thead><tbody>{structure.indexes.map(index=><tr key={index.name}><td>{index.name}</td><td>{index.columns.join(', ')}</td><td>{index.unique?'是':'否'}</td><td>{index.primary?'是':'否'}</td></tr>)}</tbody></table>:null}
       {structure.foreignKeys.length?<table className="database-object-table" aria-label="外键"><thead><tr><th>约束</th><th>列</th><th>目标</th><th>目标列</th></tr></thead><tbody>{structure.foreignKeys.map(key=><tr key={key.name}><td>{key.name}</td><td>{key.columns.join(', ')}</td><td>{key.targetSchema}.{key.targetTable}</td><td>{key.targetColumns.join(', ')}</td></tr>)}</tbody></table>:null}
       <pre className="database-ddl" tabIndex={0}>{structure.ddl??`此引擎没有可保真读取的完整 DDL（${statusLabels[structure.status]}）。`}</pre></div>
      :<p className="database-muted">{loading?'正在读取结构…':'无法读取结构。'}</p>}
      {structure&&structure.columns.length?<DatabaseBrowsePanel key={`${schema??''}.${selected.name}`} target={target} schema={schema} table={selected.name} structure={structure} initialFilters={related&&related.table===selected.name?related.filters:undefined} related={!!related&&related.table===selected.name} autoLoad={!!related&&related.table===selected.name&&related.filters.some(filter=>filter.value!=='')}/>:null}
     </>}
    </section>
   </div>
  </div>
 </Dialog>
 {graph&&selected?<DatabaseRelationGraph session={session} engine={engine} request={{schema,table:selected.name,scopes:[schema??'main']}} onInsertJoin={sql=>{onInsert(sql);setGraph(false);}} onOpenRows={openRelated} onClose={()=>setGraph(false)}/>:null}
 </>;
}
