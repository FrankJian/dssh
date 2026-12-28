import {useEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {useVirtualizer} from '@tanstack/react-virtual';
import {Icon} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
import type {DatabaseProfile,DatabaseSession,DatabaseEngineInfo} from '../models/database';
import * as api from '../services/database';
import {catalogColumnDetail,catalogObjects,catalogStructure,defaultDatabaseSchema,isInternalDatabaseSchema,type CatalogObject,type CatalogStructure} from './catalogView';
import {DatabaseEngineIcon,databaseEngineAccessibleName} from './DatabaseEngineIcon';
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';

const errorText=(reason:unknown)=>reason instanceof Error?reason.message:'无法读取数据库目录。';
const objectKind=(kind:string)=>kind.toLowerCase();
const isView=(object:CatalogObject)=>['view','materializedview','foreign table'].includes(objectKind(object.kind));
const objectLabel=(object:CatalogObject)=>isView(object)?'视图':'表';
const objectIcon=(object:CatalogObject)=>isView(object)?'view' as const:'table' as const;
const formatCount=(value:number)=>value.toLocaleString('zh-CN');

/**
 * The connection is the root of a DataGrip-style database tree. This pane
 * deliberately reads metadata only; opening a table is a separate explicit
 * action and expanding nodes never executes user SQL.
 */
export function DatabaseExplorer({profiles,matches,sessions,engines=[],busy,refreshing=false,search,onSearch,selectedProfile,onSelect,onConnect,onConsolePicker,onOpen,onOpenDatabase,selectedSessionId,onManage,onRefresh,onNew}:{
  profiles:DatabaseProfile[];
  matches:DatabaseProfile[];
  sessions:DatabaseSession[];
  engines:DatabaseEngineInfo[];
  busy:boolean;
  refreshing?:boolean;
  search:string;
  onSearch:(value:string)=>void;
  selectedProfile:string;
  onSelect:(id:string)=>void;
  onConnect:(id:string)=>void;
  onConsolePicker:()=>void;
  onOpen:(session:DatabaseSession,schema:string|null,table:string)=>void;
  onOpenDatabase:(session:DatabaseSession,database:string)=>void;
  selectedSessionId:string;
  onManage:()=>void;
  onRefresh:()=>void;
  onNew:()=>void;
}){
  const [revision,setRevision]=useState(0);
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const [searchOpen,setSearchOpen]=useState(()=>!!search.trim());
  const host=useRef<HTMLDivElement>(null);
  const searchRef=useRef<HTMLInputElement>(null);
  const needle=search.trim().toLocaleLowerCase();
  useEffect(()=>{if(search.trim())setSearchOpen(true);},[search]);
  useEffect(()=>{if(searchOpen)searchRef.current?.focus({preventScroll:true});},[searchOpen]);

  const filtered=useMemo(()=>{
    if(matches.length)return matches;
    // A table search that matches no connection keeps live roots visible so
    // the same query can filter objects inside already-expanded schemas.
    if(!needle)return profiles;
    const hasSession=(profile:DatabaseProfile)=>sessions.some(session=>session.profileId===profile.id&&['ready','running','cancelling'].includes(session.status));
    return profiles.filter(hasSession);
  },[profiles,matches,sessions,needle]);

  // Roots stay virtualized for large connection libraries. Children are lazy
  // and bounded by their catalog pages rather than mounting a full database.
  const roots=useVirtualizer({count:filtered.length,getScrollElement:()=>host.current,estimateSize:()=>34,overscan:5,getItemKey:index=>filtered[index].id});
  const visibleRoots=roots.getVirtualItems();
  const connectedSessions=useMemo(()=>sessions.filter(session=>['ready','running','cancelling'].includes(session.status)),[sessions]);
  const allRootKeys=useMemo(()=>filtered.filter(profile=>connectedSessions.some(session=>session.profileId===profile.id)).map(profile=>profile.id),[filtered,connectedSessions]);
  return <aside className="database-explorer" aria-label="数据库资源管理器">
    <header className="database-explorer__header">
      <div className="database-explorer__title"><strong>数据库资源管理器</strong></div>
      <div className="database-explorer__header-actions">
      <div className="database-explorer__tree-actions" role="group" aria-label="树层级操作">
        <IconButton label="展开全部已连接" title="展开全部已连接" disabled={busy||!allRootKeys.length} onClick={()=>setExpanded(current=>new Set([...current,...allRootKeys]))}><Icon name="expand-all"/></IconButton>
        <IconButton label="折叠全部" title="折叠全部" disabled={busy||!expanded.size} onClick={()=>setExpanded(new Set())}><Icon name="collapse-all"/></IconButton>
      </div>
        <IconButton className={searchOpen?'is-active':''} label={searchOpen?'关闭搜索':'搜索连接或对象'} title={searchOpen?'关闭搜索':'搜索连接或对象'} onClick={()=>{if(searchOpen&&search.trim())onSearch('');setSearchOpen(value=>!value);}}><Icon name="search"/></IconButton>
      </div>
    </header>
    <div className="database-explorer__toolbar" role="toolbar" aria-label="数据库资源管理器操作">
        <IconButton label="新建连接" title="新建连接" disabled={busy} onClick={onNew}><Icon name="plus"/></IconButton>
        <IconButton label="连接管理" title="连接管理" onClick={onManage}><Icon name="settings"/></IconButton>
        <IconButton label="刷新目录" title="刷新目录" busy={refreshing} disabled={busy||refreshing} onClick={()=>{setRevision(value=>value+1);onRefresh();}}><Icon name="refresh"/></IconButton>
        <IconButton label="查询控制台" disabled={!selectedProfile||busy} onClick={onConsolePicker}><Icon name="terminalTool"/></IconButton>

    </div>
    {searchOpen?<label className="database-explorer-search"><Icon name="search" width="15" height="15"/><input ref={searchRef} type="search" aria-label="搜索连接或对象" placeholder="搜索连接或对象" value={search} onChange={event=>onSearch(event.target.value)} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();if(search)onSearch('');setSearchOpen(false);}}}/>{search?<button aria-label="清除搜索" title="清除搜索" type="button" onClick={()=>{onSearch('');searchRef.current?.focus();}}><Icon name="close" width="13" height="13"/></button>:null}</label>:null}
    <div ref={host} className="database-explorer-roots">
      <div style={{height:roots.getTotalSize(),position:'relative'}}>
      <div style={{transform:`translateY(${visibleRoots[0]?.start??0}px)`}}>
      {visibleRoots.map(row=>{const profile=filtered[row.index];const session=connectedSessions.find(item=>item.profileId===profile.id&&item.id===selectedSessionId)??connectedSessions.find(item=>item.profileId===profile.id);const open=expanded.has(profile.id)||!!needle;return <div key={profile.id} ref={roots.measureElement} data-index={row.index} className="database-explorer-root">
        <ConnectionNode
          profile={profile}
          onOpenDatabase={onOpenDatabase}
          session={session}
          sessionRevision={revision}
          bodyId={`database-tree-${profile.id}`}
          engines={engines}
          busy={busy}
          open={open}
          selected={selectedProfile===profile.id}
          onToggle={()=>setExpanded(old=>{const next=new Set(old);if(next.has(profile.id))next.delete(profile.id);else next.add(profile.id);return next;})}
          onSelect={()=>onSelect(profile.id)}
          onConnect={()=>onConnect(profile.id)}
          search={needle}
          onOpen={onOpen}
        />
      </div>;})}</div></div>
      {!filtered.length?<p className="database-tree-note" role="status">{needle?'没有匹配的连接':'还没有数据库连接'}</p>:null}
    </div>
  </aside>;
}

function ConnectionNode({profile,session,sessionRevision,bodyId,open,selected,onToggle,onSelect,search,onOpen,onOpenDatabase}:{
  profile:DatabaseProfile;
  session:DatabaseSession|undefined;
  sessionRevision:number;
  bodyId:string;
  engines:DatabaseEngineInfo[];
  busy:boolean;
  open:boolean;
  selected:boolean;
  onToggle:()=>void;
  onSelect:()=>void;
  onConnect:()=>void;
  search:string;
  onOpen:(session:DatabaseSession,schema:string|null,table:string)=>void;
  onOpenDatabase:(session:DatabaseSession,database:string)=>void;
}) {
  const target=profile.config.target;
  const targetText=target.kind==='network'?`${target.host}:${target.port}`:target.path;
  const connected=!!session;
  const [schemas,setSchemas]=useState<string[]>([]);
  const allDatabases=target.kind==='network'&&!target.database;
  const postgresAll=allDatabases&&(profile.config.engine==='postgres'||profile.config.engine==='postgresql');
  const [postgresDatabase,setPostgresDatabase]=useState<{name:string;schemas:string[]}|null>(null);
  const [schemaNext,setSchemaNext]=useState<string|null>(null);
  const [schemaLoading,setSchemaLoading]=useState(false);
  const catalogEpoch=useRef(0);
  const [catalogError,setCatalogError]=useState('');
  const [visibleSchemas,setVisibleSchemas]=useState<Set<string>>(()=>new Set());
  const [pickerOpen,setPickerOpen]=useState(false);
  const [pickerPosition,setPickerPosition]=useState<{left:number;top?:number;bottom?:number;width:number;maxHeight:number}|null>(null);
  const pickerFocus=useRef<HTMLElement|null>(null);
  const badgeRef=useRef<HTMLButtonElement|null>(null);
  const pickerRef=useRef<HTMLDivElement|null>(null);

  useEffect(()=>{
    const epoch=++catalogEpoch.current;
    setSchemaNext(null);setPostgresDatabase(null);
    if(!session){setSchemas([]);setCatalogError('');setVisibleSchemas(new Set());setPickerOpen(false);return;}
    setSchemaLoading(true);
    const target={sessionId:session.id,sessionGeneration:session.generation};
    void (async()=>{
      const page=await api.getDatabaseCatalog({target,query:{section:postgresAll?'databases':'schemas',schema:null,object:null,search:'',after:null,limit:200},refresh:sessionRevision>0});
      let context:{name:string;schemas:string[]}|null=null;
      if(postgresAll){
        const [schemas,status]=await Promise.all([
          api.getDatabaseCatalog({target,query:{section:'schemas',schema:null,object:null,search:'',after:null,limit:200},refresh:sessionRevision>0}),
          api.getDatabaseExecutionContext(target),
        ]);
        context={name:status.database,schemas:catalogObjects(schemas).map(item=>item.name)};
      }
      if(epoch!==catalogEpoch.current)return;
      const names=catalogObjects(page).map(item=>item.name);
      const preferred=defaultDatabaseSchema(profile.config.engine,names,profile.config.target.kind==='network'?profile.config.target:{database:'main',schema:null});
      setSchemas(names);setSchemaNext(page.next);setPostgresDatabase(context);
      setVisibleSchemas(allDatabases?new Set(names):preferred?new Set([preferred]):new Set());
      setCatalogError(page.note??'');
    })().catch(reason=>{if(epoch===catalogEpoch.current)setCatalogError(errorText(reason));})
      .finally(()=>{if(epoch===catalogEpoch.current)setSchemaLoading(false);});
    return()=>{catalogEpoch.current++;};
  },[session?.id,session?.generation,sessionRevision,profile.config.engine,allDatabases,postgresAll]);

  async function loadMoreDatabases(){
    if(!session||!schemaNext||schemaLoading)return;
    const epoch=catalogEpoch.current;
    setSchemaLoading(true);setCatalogError('');
    try{
      const page=await api.getDatabaseCatalog({target:{sessionId:session.id,sessionGeneration:session.generation},query:{section:postgresAll?'databases':'schemas',schema:null,object:null,search:'',after:schemaNext,limit:200},refresh:false});
      if(epoch!==catalogEpoch.current)return;
      const names=catalogObjects(page).map(item=>item.name);
      setSchemas(current=>[...new Set([...current,...names])]);setSchemaNext(page.next);
      if(allDatabases)setVisibleSchemas(current=>new Set([...current,...names]));
      setCatalogError(page.note??'');
    }catch(reason){if(epoch===catalogEpoch.current)setCatalogError(errorText(reason));}
    finally{if(epoch===catalogEpoch.current)setSchemaLoading(false);}
  }

  useEffect(()=>{
    if(!session)setPickerOpen(false);
  },[session]);

  useEffect(()=>{
    if(!pickerOpen||!badgeRef.current)return;
    const place=(event?: Event)=>{
      if (event?.target instanceof Node && pickerRef.current?.contains(event.target)) return;
      const rect=badgeRef.current?.getBoundingClientRect();
      if(!rect)return;
      const width = Math.min(320, Math.max(0, window.innerWidth - 24));
      const left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12));
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      if (above > below && below < 400) {
        setPickerPosition({ left, width, bottom: window.innerHeight - rect.top + 4, maxHeight: above });
      } else {
        setPickerPosition({ left, width, top: rect.bottom + 4, maxHeight: below });
      }
    };
    place();
    window.addEventListener('resize',place);
    window.addEventListener('scroll',place,true);
    const frame=window.requestAnimationFrame(()=>pickerRef.current?.querySelector<HTMLInputElement>('input')?.focus({preventScroll:true}));
    return()=>{
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize',place);
      window.removeEventListener('scroll',place,true);
    };
  },[pickerOpen]);

  useEffect(()=>{
    if(!pickerOpen)return;
    const close=(reason:'outside'|'escape')=>{
      setPickerOpen(false);
      if(reason==='escape')pickerFocus.current?.focus({preventScroll:true});
    };
    const onPointer=(event:PointerEvent)=>{
      const node=event.target as Node;
      if(badgeRef.current?.contains(node)||pickerRef.current?.contains(node))return;
      close('outside');
    };
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        event.preventDefault();
        event.stopPropagation();
        close('escape');
      }
    };
    document.addEventListener('pointerdown',onPointer,true);
    document.addEventListener('keydown',onKey,true);
    return()=>{
      document.removeEventListener('pointerdown',onPointer,true);
      document.removeEventListener('keydown',onKey,true);
    };
  },[pickerOpen]);

  const visible=search?schemas:schemas.filter(schema=>visibleSchemas.has(schema));
  const schemaCount=`${visibleSchemas.size}/${schemas.length}${schemaNext?'+':''}`;
  const allVisible=schemas.length>0&&visibleSchemas.size===schemas.length;
  const someVisible=visibleSchemas.size>0&&!allVisible;
  const preferred=allDatabases?null:defaultDatabaseSchema(profile.config.engine,schemas,profile.config.target.kind==='network'?profile.config.target:{database:'main',schema:null});
  const toggleSchema=(schema:string)=>{
    setVisibleSchemas(current=>{
      const next=new Set(current);
      if(next.has(schema))next.delete(schema);else next.add(schema);
      return next;
    });
  };
  return <div className="database-tree-connection">
    <div className="database-tree-row database-tree-row--connection" data-selected={selected||undefined} style={{'--database-depth':0} as CSSProperties}>
      <button aria-controls={open?bodyId:undefined} className="database-tree-twisty" aria-label={`${open?'折叠':'展开'} ${profile.config.name}`} aria-expanded={open} onClick={onToggle} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <button className={`database-tree-connection-name${selected?' is-selected':''}`} onClick={onSelect} title={`${databaseEngineAccessibleName(profile.config.engine)} · ${targetText}${connected?`\n已显示 ${visibleSchemas.size}/${schemas.length} 个 schema`:''}`} type="button">
        <i className={connected?'is-connected':''} aria-label={connected?'已连接':'未连接'}/>
        <DatabaseEngineIcon engine={profile.config.engine}/>
        <span>{profile.config.name}</span>
      </button>
      {connected?<button ref={badgeRef} className={`database-tree-connection-count${pickerOpen?' is-open':''}`}
          aria-label={`选择显示的数据库，当前显示 ${visibleSchemas.size}/${schemas.length}`}
          aria-expanded={pickerOpen}
          aria-haspopup="dialog"
          title="选择显示的数据库"
          onClick={()=>{if(pickerOpen){setPickerOpen(false);badgeRef.current?.focus();}else{pickerFocus.current=badgeRef.current;setPickerOpen(true);}}}
          type="button"
        >{schemaCount}</button>:null}
    </div>
    {open?<div className="database-tree-children" id={bodyId} role="group">{
      session
        ?postgresAll&&!postgresDatabase?<p className="database-tree-note" role="status">{catalogError||'读取数据库目录…'}</p>:<><ConnectionTree key={session.id+session.generation} postgresDatabase={postgresDatabase} onOpenDatabase={onOpenDatabase} session={session} profile={profile} search={search} schemas={visible} catalogError={catalogError} revision={sessionRevision} onOpen={onOpen}/>{schemaNext?<button className="database-tree-more" disabled={schemaLoading} onClick={()=>void loadMoreDatabases()} type="button">加载更多数据库</button>:null}</>
        :<div className="database-tree-note database-tree-note--inline">尚未连接</div>
    }</div>:null}
    {pickerOpen&&pickerPosition?createPortal(
      <div ref={pickerRef} className="database-schema-picker is-glass-overlay" role="dialog" aria-label="选择显示的数据库" style={pickerPosition}>
        <div className="database-schema-picker__header">
          <label className="database-schema-picker__option">
            <input type="checkbox" checked={allVisible} ref={element=>{if(element)element.indeterminate=someVisible;}} onChange={()=>setVisibleSchemas(allVisible?new Set():new Set(schemas))}/>
            <span>{allDatabases?'所有数据库':'所有架构'}</span>
          </label>
        </div>
        <ul className="database-schema-picker__list">
          {preferred?<li><label className="database-schema-picker__option">
            <input type="checkbox" checked={visibleSchemas.has(preferred)} onChange={()=>toggleSchema(preferred)}/>
            <span className="database-schema-picker__name">默认架构</span><span className="database-schema-picker__hint">({preferred})</span>
          </label></li>:null}
          {schemas.filter(schema=>schema!==preferred).map(schema=><li key={schema}><label className="database-schema-picker__option">
            <input type="checkbox" checked={visibleSchemas.has(schema)} onChange={()=>toggleSchema(schema)}/>
            <span className="database-schema-picker__name">{schema}</span>
            {isInternalDatabaseSchema(profile.config.engine,schema)?<Icon className="database-schema-picker__internal" name="zap" width="14" height="14"/>:null}
          </label></li>)}
        </ul>
      </div>,document.body
    ):null}
  </div>;
}

function ConnectionTree({session,profile,search,schemas,catalogError,revision,onOpen,postgresDatabase,onOpenDatabase}:{
  session:DatabaseSession;
  profile:DatabaseProfile;
  search:string;
  schemas:string[];
  catalogError:string;
  revision:number;
  postgresDatabase:{name:string;schemas:string[]}|null;
  onOpenDatabase:(session:DatabaseSession,database:string)=>void;
  onOpen:(session:DatabaseSession,schema:string|null,table:string)=>void;
}) {
  const [expandedSchemas,setExpandedSchemas]=useState<Set<string>>(()=>new Set());
  const schemaGlyph=profile.config.engine==='postgres'||profile.config.engine==='postgresql'?'schema':'database';
  useEffect(()=>{
    // SQLite has one real namespace; reveal its tables immediately.
    if(profile.config.engine==='sqlite'&&schemas.length===1)setExpandedSchemas(new Set(schemas));
  },[profile.config.engine,schemas.length]);
  return <div className="database-tree-schemas">
    {catalogError?<p role="status" className="database-tree-note">{catalogError}</p>:null}
    <div className="database-tree-children">
      {postgresDatabase?schemas.map(database=>{const databaseKey=JSON.stringify(['database',database]);return <div className="database-tree-schema" key={database}>
        <div className="database-tree-row database-tree-row--schema">
          <button className="database-tree-twisty" type="button" aria-label={`${expandedSchemas.has(databaseKey)?'折叠':'展开'} ${database}`} aria-expanded={expandedSchemas.has(databaseKey)} onClick={()=>{
            if(database!==postgresDatabase.name){onOpenDatabase(session,database);return;}
            setExpandedSchemas(current=>{const next=new Set(current);if(next.has(databaseKey))next.delete(databaseKey);else next.add(databaseKey);return next;});
          }}><Icon name="chevron-right" width="14" height="14"/></button>
          <DatabaseTreeGlyph name="database"/>
          <span className="database-tree-label">{database}</span>
          {database!==postgresDatabase.name?<IconButton label={`打开数据库 ${database}`} onClick={()=>onOpenDatabase(session,database)}><Icon name="database"/></IconButton>:null}
        </div>
        {database===postgresDatabase.name&&expandedSchemas.has(databaseKey)?<div className="database-tree-children" role="group">
          {postgresDatabase.schemas.map(schema=><SchemaTree key={schema} session={session} schema={schema} glyph="schema" search={search} open={expandedSchemas.has(JSON.stringify(['schema',database,schema]))} onToggle={()=>setExpandedSchemas(current=>{const next=new Set(current);const key=JSON.stringify(['schema',database,schema]);if(next.has(key))next.delete(key);else next.add(key);return next;})} onOpen={onOpen}/>)}
        </div>:null}
      </div>;}):schemas.length?schemas.map(schema=><SchemaTree key={schema} session={session} schema={schema} glyph={schemaGlyph} search={search} open={expandedSchemas.has(schema)} onToggle={()=>setExpandedSchemas(current=>{const next=new Set(current);if(next.has(schema))next.delete(schema);else next.add(schema);return next;})} onOpen={onOpen}/>):<p className="database-tree-note" role="status">未选择显示的架构</p>}
      {profile.config.engine==='mysql'||profile.config.engine==='mariadb'
        ?<ServerObjects key={JSON.stringify([session.id,session.generation])} session={session} search={search} revision={revision}/>
        :null}
    </div>
  </div>;
}

function ServerObjects({session,search,revision}:{session:DatabaseSession;search:string;revision:number}) {
  const [open,setOpen]=useState(false);
  return <div className="database-tree-group">
    <div className="database-tree-row database-tree-row--group database-tree-row--server" data-open={open||undefined}>
      <button className="database-tree-twisty" aria-label={open?'折叠 服务器对象':'展开 服务器对象'} aria-expanded={open} onClick={()=>setOpen(!open)} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <span className="database-tree-folder"><DatabaseTreeGlyph name="server"/></span>
      <button className="database-tree-label-button" aria-expanded={open} onClick={()=>setOpen(!open)} type="button">服务器对象</button>
    </div>
    {open?<div className="database-tree-children" role="group"><Collations session={session} search={search} revision={revision}/></div>:null}
  </div>;
}

const collationPageSize=100;
const collationLimit=1000;

function Collations({session,search,revision}:{session:DatabaseSession;search:string;revision:number}) {
  const [open,setOpen]=useState(false);
  const [names,setNames]=useState<string[]>([]);
  const [next,setNext]=useState<string|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [failedCursor,setFailedCursor]=useState<string|null>(null);
  const version=useRef(0);
  const loadedRevision=useRef(revision);

  async function load(after:string|null,refresh=false) {
    const epoch=++version.current;
    setBusy(true);
    setError('');
    try {
      const page=await api.getDatabaseCatalog({
        target:{sessionId:session.id,sessionGeneration:session.generation},
        query:{section:'collations',schema:null,object:null,search,after,limit:collationPageSize},
        refresh,
      });
      if(epoch!==version.current)return;
      if(page.status!=='complete'&&!(page.status==='truncated'&&page.next)){
        setError(page.note??'无法完整读取排序规则。');
        setFailedCursor(after);
        return;
      }
      const entries=catalogObjects(page).map(object=>object.name);
      setNames(current=>after?[...new Set([...current,...entries])]:entries);
      setNext(page.next);
      setLoaded(true);
    }catch(reason){
      if(epoch===version.current){setError(errorText(reason));setFailedCursor(after);}
    }finally{
      if(epoch===version.current)setBusy(false);
    }
  }

  useEffect(()=>{
    if(!open)return;
    setNames([]);
    setNext(null);
    setLoaded(false);
    const refresh=loadedRevision.current!==revision;
    loadedRevision.current=revision;
    void load(null,refresh);
    return()=>{version.current++;};
  },[open,search,revision]);

  return <div className="database-tree-structure-group">
    <div className="database-tree-row database-tree-row--structure-group" data-open={open||undefined}>
      <button className="database-tree-twisty" aria-label={open?'折叠 排序规则':'展开 排序规则'} aria-expanded={open} onClick={()=>setOpen(!open)} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <span className="database-tree-folder"><DatabaseTreeGlyph name="folder"/></span>
      <button className="database-tree-label-button" aria-expanded={open} onClick={()=>setOpen(!open)} type="button">排序规则</button>
      {loaded?<span className="database-tree-count">{formatCount(names.length)}{next?'+':''}</span>:null}
    </div>
    {open?<div className="database-tree-children" role="group" aria-busy={busy}>
      {names.map(name=><div key={name} className="database-tree-row database-tree-row--property database-tree-row--collation" title={name}>
        <span className="database-tree-spacer"/>
        <DatabaseTreeGlyph name="collation"/>
        <span className="database-tree-property-name">{name}</span>
      </div>)}
      {busy?<p className="database-tree-note" role="status">加载排序规则…</p>:null}
      {loaded&&!names.length?<p className="database-tree-note" role="status">{search?'没有匹配的排序规则':'服务器未返回排序规则。'}</p>:null}
      {error?<><p className="database-tree-note" role="status">{error}</p><button className="database-tree-more" onClick={()=>void load(failedCursor,true)} type="button">重试</button></>:null}
      {next&&!busy&&!error?(names.length>=collationLimit
        ?<p className="database-tree-note" role="status">已显示前 1,000 条，请搜索以缩小范围。</p>
        :<button className="database-tree-more" onClick={()=>void load(next)} type="button">加载更多排序规则</button>):null}
    </div>:null}
  </div>;
}

function SchemaTree({session,schema,glyph,search,open,onToggle,onOpen}:{
  session:DatabaseSession;
  schema:string;
  glyph:'database'|'schema';
  search:string;
  open:boolean;
  onToggle:()=>void;
  onOpen:(session:DatabaseSession,schema:string|null,table:string)=>void;
}) {
  const [objects,setObjects]=useState<CatalogObject[]>([]);
  const [next,setNext]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [loadedSearch,setLoadedSearch]=useState('');
  const version=useRef(0);
  const target={sessionId:session.id,sessionGeneration:session.generation};
  async function load(cursor:string|null){
    const epoch=++version.current;setBusy(true);setError('');
    try{
      const page=await api.getDatabaseCatalog({target,query:{section:'objects',schema,object:null,search,after:cursor,limit:100},refresh:false});
      if(epoch!==version.current)return;
      setObjects(old=>cursor?[...old,...catalogObjects(page)].slice(0,1000):catalogObjects(page));
      setNext(page.next);setLoaded(true);setLoadedSearch(search);setError(page.note??'');
    }catch(reason){if(epoch===version.current)setError(errorText(reason));}
    finally{if(epoch===version.current)setBusy(false);}
  }
  useEffect(()=>{if(!open)return;void load(null);return()=>{version.current++;};},[open,search,session.generation]);
  const tables=objects.filter(object=>!isView(object));
  const views=objects.filter(isView);
  return <div className="database-tree-schema">
    <div className="database-tree-row database-tree-row--schema" data-open={open||undefined}>
      <button className="database-tree-twisty" aria-label={`${open?'折叠':'展开'} ${schema}`} aria-expanded={open} onClick={onToggle} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <DatabaseTreeGlyph name={glyph}/>
      <button className="database-tree-label-button" aria-expanded={open} onClick={onToggle} title={schema} type="button">{schema}</button>
    </div>
    {open?<div className="database-tree-children" role="group">
      {error?<p className="database-tree-note" role="status">{error}</p>:null}
      {!loaded&&!error?<p className="database-tree-note" role="status">加载中…</p>:null}
      {loaded?<ObjectGroup label="表" items={tables} iconName="table" session={session} schema={schema} onOpen={onOpen} emptyHint={loadedSearch?'没有匹配的对象':'此 schema 没有可浏览的表或视图'}/>:null}
      {views.length?<ObjectGroup label="虚拟视图" items={views} iconName="view" session={session} schema={schema} onOpen={onOpen}/>:null}
      {busy?<p className="database-tree-note" role="status">更新中…</p>:null}
      {next?<button className="database-tree-more" disabled={busy||objects.length>=1000} onClick={()=>void load(next)} type="button">{objects.length>=1000?'已显示前 1,000 个对象，请用顶部搜索缩小范围':'加载更多'}</button>:null}
    </div>:null}
  </div>;
}

function ObjectGroup({label,items,iconName,session,schema,onOpen,emptyHint}:{
  label:string;
  items:CatalogObject[];
  iconName:'table'|'view';
  session:DatabaseSession;
  schema:string;
  onOpen:(session:DatabaseSession,schema:string|null,table:string)=>void;
  emptyHint?:string;
}) {
  const [open,setOpen]=useState(true);
  return <div className={`database-tree-group database-tree-group--${iconName}`}>
    <div className="database-tree-row database-tree-row--group" data-open={open||undefined}>
      <button className="database-tree-twisty" aria-label={`${open?'折叠':'展开'} ${label}`} aria-expanded={open} onClick={()=>setOpen(value=>!value)} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <span className="database-tree-folder"><DatabaseTreeGlyph name={iconName==='view'?'viewFolder':'folder'}/></span>
      <button className="database-tree-label-button" aria-expanded={open} onClick={()=>setOpen(value=>!value)} type="button">{label}</button>
      <span className="database-tree-count">{formatCount(items.length)}</span>
    </div>
    {open?<div className="database-tree-children" role="group">{items.length?items.map(object=><TableNode key={`${iconName}:${object.name}`} session={session} schema={schema} object={object} onOpen={()=>onOpen(session,schema,object.name)}/>):emptyHint?<p className="database-tree-note" role="status">{emptyHint}</p>:null}</div>:null}
  </div>;
}

function TableNode({session,schema,object,onOpen}:{
  session:DatabaseSession;
  schema:string;
  object:CatalogObject;
  onOpen:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [structure,setStructure]=useState<CatalogStructure|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!open)return;
    let current=true;
    const section=(section:'columns'|'indexes'|'foreignKeys')=>api.getDatabaseCatalog({target:{sessionId:session.id,sessionGeneration:session.generation},query:{section,schema,object:object.name,search:'',after:null,limit:200},refresh:false});
    void Promise.all([section('columns'),section('indexes'),section('foreignKeys')]).then(([columns,indexes,keys])=>{
      if(current)setStructure(catalogStructure(columns,indexes,keys,null,true));
    }).catch(reason=>{if(current)setError(errorText(reason));});
    return()=>{current=false;};
  },[open,session.id,session.generation,schema,object.name]);
  return <div className="database-tree-table">
    <div className="database-tree-row database-tree-row--object">
      <button className="database-tree-twisty" aria-label={`${open?'折叠':'展开'} ${object.name} 结构`} aria-expanded={open} onClick={()=>setOpen(value=>!value)} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <DatabaseTreeGlyph name={objectIcon(object)}/>
      <button className="database-tree-object-name" onClick={onOpen} title={`${schema}.${object.name} · ${objectLabel(object)}`} type="button">{object.name}</button>
    </div>
    {open?<div className="database-tree-children" role="group">
      {error?<p role="alert" className="database-tree-note">{error}</p>:null}
      {!structure&&!error?<p className="database-tree-note" role="status">加载结构…</p>:null}
      {structure?<>
        <StructureGroup label="列" count={structure.columns.length}>
          {structure.columns.map(column=><div key={column.name} className="database-tree-row database-tree-row--property" title={catalogColumnDetail(column)}>
            <span className="database-tree-spacer"/>
            <DatabaseTreeGlyph name={structure.primaryKey.includes(column.name)?'key':'column'} primary={structure.primaryKey.includes(column.name)}/>
            <span className="database-tree-property-name">{column.name}</span>
            <span className="database-tree-type">{catalogColumnDetail(column)}</span>
          </div>)}
        </StructureGroup>
        <StructureGroup label="键" count={structure.primaryKey.length+structure.indexes.filter(index=>!index.primary&&index.unique).length}>
          {structure.primaryKey.length?<KeyRow label="PRIMARY" columns={structure.primaryKey} primary/>:null}
          {structure.indexes.filter(index=>!index.primary&&index.unique).map(index=><KeyRow key={`key:${index.name}`} label={index.name} columns={index.columns}/>) }
        </StructureGroup>
        <StructureGroup label="索引" count={structure.indexes.length}>
          {structure.indexes.map(index=><div key={`index:${index.name}`} className="database-tree-row database-tree-row--property" title={index.columns.length?`${index.name} (${index.columns.join(', ')})${index.definition?`\n${index.definition}`:''}`:index.definition??undefined}>
            <span className="database-tree-spacer"/>
            <DatabaseTreeGlyph name="index" primary={index.primary}/>
            <span className="database-tree-property-name">{index.name}</span>
            {index.unique?<small className="database-tree-inline-badge" title="唯一索引">U</small>:null}
          </div>)}
        </StructureGroup>
        {structure.foreignKeys.length?<StructureGroup label="外键" count={structure.foreignKeys.length}>
          {structure.foreignKeys.map(key=><div key={`fk:${key.name}`} className="database-tree-row database-tree-row--property" title={`${key.targetSchema}.${key.targetTable} (${key.targetColumns.join(', ')})`}>
            <span className="database-tree-spacer"/>
            <DatabaseTreeGlyph name="foreignKey"/>
            <span className="database-tree-property-name">{key.name}</span>
            <span className="database-tree-type">{key.columns.join(', ')}</span>
          </div>)}
        </StructureGroup>:null}
      </>:null}
    </div>:null}
  </div>;
}

function StructureGroup({label,count,children}:{label:string;count:number;children:ReactNode}) {
  const [open,setOpen]=useState(true);
  return <div className="database-tree-structure-group">
    <div className="database-tree-row database-tree-row--structure-group" data-open={open||undefined}>
      <button className="database-tree-twisty" aria-label={`${open?'折叠':'展开'} ${label}`} aria-expanded={open} onClick={()=>setOpen(value=>!value)} type="button"><Icon name="chevron-right" width="14" height="14"/></button>
      <span className="database-tree-folder"><DatabaseTreeGlyph name="folder"/></span>
      <button className="database-tree-label-button" aria-expanded={open} onClick={()=>setOpen(value=>!value)} type="button">{label}</button>
      <span className="database-tree-count">{formatCount(count)}</span>
    </div>
    {open?<div className="database-tree-children" role="group">{children}</div>:null}
  </div>;
}

function KeyRow({label,columns,primary=false}:{label:string;columns:string[];primary?:boolean}) {
  return <div className="database-tree-row database-tree-row--property">
    <span className="database-tree-spacer"/>
    <DatabaseTreeGlyph name="key" primary={primary}/>
    <span className="database-tree-property-name">{label}</span>
    <span className="database-tree-type">{columns.join(', ')}</span>
  </div>;
}
