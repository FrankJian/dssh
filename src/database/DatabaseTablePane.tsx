import {DatabaseOutputPortal} from './DatabaseOutputPortal';
import {useEffect,useRef,useState} from 'react';
import type {DatabaseSession} from '../models/database';
import type {DatabaseBrowsePage,DatabaseBrowseStatement} from '../models/databaseBrowse';
import * as api from '../services/database';
import {catalogStructure,type CatalogStructure,type BrowseFilterDraft} from './catalogView';
import {DatabaseBrowsePanel} from './DatabaseBrowsePanel';
import {DatabaseObjectDetail} from './DatabaseObjectDetail';
import {DatabaseResizeHandle} from './DatabaseResizeHandle';
import {IconButton} from '../ui/IconButton';
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';
import {Icon} from '../ui/Icon';
import {tableSelectSql} from './sqlObject';
import {DatabaseSqlOutput} from './DatabaseSqlOutput';
import {loadTableColumns} from './tableMetadata';

export interface DatabaseTableTab {id:string;sessionId:string;generation:string;schema:string|null;table:string;filters?:BrowseFilterDraft[];autoLoad?:boolean}

export function DatabaseTablePane({outputHost,tab,session,engine,active,height,onHeight,onHeightCommit,onConsole,onPendingChange}:{
  onPendingChange?:(count:number,busy:boolean)=>void;
  outputHost?:HTMLElement|null;
  tab:DatabaseTableTab;
  session:DatabaseSession;
  engine:string;
  active:boolean;
  height:number;
  onHeight:(value:number)=>void;
  onHeightCommit:(value:number)=>void;
  onConsole:(sql:string)=>void;
}){
 const [structure,setStructure]=useState<CatalogStructure|null>(null);
 const [error,setError]=useState('');
 const [mode,setMode]=useState<'data'|'structure'>('data');
 const [statements,setStatements]=useState<DatabaseBrowseStatement[]>([]);
 const [outputHeight,setOutputHeight]=useState(height);
 const container=useRef<HTMLDivElement>(null);
 const [max,setMax]=useState(600);
 useEffect(()=>{setOutputHeight(height);},[height]);
 useEffect(()=>{const element=container.current;if(!element)return;const observer=new ResizeObserver(()=>setMax(Math.max(220,element.clientHeight-180)));observer.observe(element);return()=>observer.disconnect();},[]);
 useEffect(()=>{let current=true;const section=(section:'columns'|'indexes',after:string|null=null)=>api.getDatabaseCatalog({target:{sessionId:session.id,sessionGeneration:session.generation},query:{section,schema:tab.schema,object:tab.table,search:'',after,limit:200},refresh:false});void Promise.all([loadTableColumns(after=>{if(!current)throw new Error('表标签已关闭。');return section('columns',after);}),section('indexes')]).then(([columns,indexes])=>{if(current){setStructure(catalogStructure(columns,indexes,null,null,true));void api.saveDatabaseBrowseState(session.profileId,tab.schema,tab.table).catch(()=>{});}}).catch(reason=>{if(current)setError(reason instanceof Error?reason.message:'无法加载表结构。');});return()=>{current=false;};},[tab.schema,tab.table,session.id,session.generation]);
 function executed(page:DatabaseBrowsePage){setStatements(page.statements??[]);}
 const top=Math.min(outputHeight,max);
 return <section className="database-table-pane" hidden={!active} aria-label={`${tab.schema?`${tab.schema}.`:''}${tab.table} 表标签`} ref={container}>
  {mode==='structure'?<header className="database-query-toolbar database-table-toolbar">
   <IconButton label="表数据" onClick={()=>setMode('data')}><DatabaseTreeGlyph name="table"/></IconButton>
   <span className="database-table-toolbar__identity"><DatabaseTreeGlyph name="table"/><strong>{tab.table}</strong></span>
  </header>:null}
  <div className="database-table-split" style={{gridTemplateRows:outputHost?"minmax(0,1fr)":`minmax(160px,1fr) 7px ${top}px`}}>
   <div className="database-table-main">
    <div hidden={mode!=='data'} className="database-table-data">
     {error?<p role="alert" className="database-error">{error}</p>:null}
     {structure?<DatabaseBrowsePanel editing={{engine,enabled:session.status==='ready'&&session.transactionState==='idle',onPendingChange:(count,busy)=>onPendingChange?.(count,busy)}} key={JSON.stringify(tab.filters??[])} target={{sessionId:session.id,sessionGeneration:session.generation}} schema={tab.schema} table={tab.table} structure={structure} active={active} initialFilters={tab.filters} related={!!tab.filters?.length} autoLoad={tab.autoLoad!==false} compact onStructure={()=>setMode('structure')} onSelectSql={()=>{if(structure)onConsole(tableSelectSql(engine,tab.schema,tab.table,structure));}} onExecuted={executed} onEvicted={()=>setStatements([])}/>:<p className="database-tree-note" role="status">正在读取表…</p>}
    </div>
    {mode==='structure'?<DatabaseObjectDetail session={session} engine={engine} schema={tab.schema} table={tab.table} onInsert={onConsole}/>:null}
   </div>
   {!outputHost&&<DatabaseResizeHandle axis="y" value={top} min={120} max={max} label="调整表数据与输出高度" onChange={value=>{setOutputHeight(value);onHeight(value);}} onCommit={value=>{setOutputHeight(value);onHeightCommit(value);}}/>}
   <DatabaseOutputPortal host={outputHost}>
   <section className="database-table-output" hidden={!active} aria-label="表操作输出">
    <header><Icon name="fileTerminal"/><strong>输出</strong><span className="database-muted">{tab.table}</span><IconButton label="清空表输出" title="清空表输出" onClick={()=>setStatements([])}><Icon name="trash"/></IconButton></header>
    {statements.length?<div className="database-statement-list">{statements.map((statement,index)=><div key={index}><DatabaseSqlOutput sql={statement.sql} engine={engine}/>{statement.parameters.length?<pre className="database-muted">{statement.parameters.map((value,index)=>`[${index+1}] = ${JSON.stringify(value)}`).join('\n')}</pre>:null}</div>)}</div>:null}
   </section>
   </DatabaseOutputPortal>
  </div>
 </section>;
}
