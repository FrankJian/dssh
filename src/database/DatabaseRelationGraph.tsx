import {useEffect,useMemo,useRef,useState} from 'react';
import {Button} from '../ui/Button';
import {Dialog} from '../ui/Dialog';
import type {DatabaseQueryTarget,DatabaseSession} from '../models/database.ts';
import {expandRelationNodes,joinPreview,layoutRelationGraph,loadRelationGraph,mergeRelationGraph,RELATION_EDGE_LIMIT,RELATION_NODE_LIMIT,relationNodeId,type GraphLayout,type RelationEdge,type RelationGraph} from './relationGraph.ts';
import {catalogStructure} from './catalogView.ts';
import {readRelationGraphLayout,writeRelationGraphLayout,type RelationGraphLayout} from './relationLayoutPreferences.ts';

const statusLabels={complete:'完整',truncated:'已截断',permissionRequired:'权限不足',unsupported:'不支持',unavailable:'不可用'} as const;
const NODE_W=196,NODE_H=72;
const VIEW_W=900,VIEW_H=520;
const MINI_W=156,MINI_H=100,MINI_PAD=9;
const emptyLayout=():GraphLayout=>({positions:new Map(),width:NODE_W,height:NODE_H});
const graphLayout=(graph:RelationGraph|null):GraphLayout=>graph?layoutRelationGraph(graph):emptyLayout();
function widthHeight(base:GraphLayout,positions:Map<string,{x:number;y:number}>):GraphLayout{
 let width=base.width,height=base.height;
 for(const point of positions.values()){width=Math.max(width,point.x+NODE_W);height=Math.max(height,point.y+NODE_H);}
 return {...base,positions,width,height};
}

export interface RelationGraphRequest {schema:string|null;table:string;scopes:string[]}

/**
 * A small SVG graph for the bounded one-hop/per-level range. Layout is
 * computed off the render path and replaced only when its generation is still
 * current; closing the dialog invalidates in-flight results.
 */
export function DatabaseRelationGraph({session,engine,request,onInsertJoin,onOpenRows,onClose,layoutScope="main"}:{session:DatabaseSession;engine:string;request:RelationGraphRequest;onInsertJoin:(sql:string,aliases:{left:string;right:string})=>void;onOpenRows:(edge:RelationEdge)=>void;onClose:()=>void;layoutScope?:string}){
 const target=useMemo<DatabaseQueryTarget>(()=>({sessionId:session.id,sessionGeneration:session.generation}),[session.id,session.generation]);
 const [graph,setGraph]=useState<RelationGraph|null>(null);
 const [structures,setStructures]=useState<Map<string,ReturnType<typeof catalogStructure>>>(new Map());
 const [scopes,setScopes]=useState<string[]>(request.scopes.length?request.scopes:[request.schema??'']);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [note,setNote]=useState('');
 const [selected,setSelected]=useState<RelationEdge|null>(null);
 const initialSaved=readRelationGraphLayout(localStorage,layoutScope,session.profileId,request.schema,request.table);
 const [scale,setScale]=useState(initialSaved?.scale??1);
 const [pan,setPan]=useState(initialSaved?.pan??{x:0,y:0});
 const [laidOut,setLaidOut]=useState<GraphLayout>(emptyLayout);
 const [layoutPending,setLayoutPending]=useState(false);
 const [layoutError,setLayoutError]=useState('');
 const [expanded,setExpanded]=useState<Set<string>>(new Set());
 const [expanding,setExpanding]=useState<string|null>(null);
 const [saved,setSaved]=useState<RelationGraphLayout|null>(initialSaved);
 const epoch=useRef(0);
 const mounted=useRef(true);
 const drag=useRef<{x:number;y:number;px:number;py:number}|null>(null);
 const layoutTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const layoutWorker=useRef<Worker|null>(null);
 const layoutEpoch=useRef(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++;clearTimeout(layoutTimer.current);};},[]);

 useEffect(()=>{
  const current=++epoch.current;setLoading(true);setError('');setSelected(null);
  void loadRelationGraph(target,scopes,{current:()=>mounted.current&&epoch.current===current}).then(result=>{
   if(!mounted.current||current!==epoch.current)return;
   setGraph(result.graph);setStructures(result.structures);
   setExpanded(new Set(result.graph.expanded??[]));
   setNote(result.graph.status==='complete'?'':`${statusLabels[result.graph.status]}${result.graph.note?`：${result.graph.note}`:''}`);
  }).catch(reason=>{if(mounted.current&&current===epoch.current)setError(reason instanceof Error?reason.message:'无法读取关系图。');})
   .finally(()=>{if(mounted.current&&current===epoch.current)setLoading(false);});
 },[target,scopes.join('\u0000')]);

 /**
  * Layout runs in a worker so a large/cyclic graph never blocks the editor.
  * Each graph change terminates the previous worker; a timeout or worker
  * failure falls back to the bounded deterministic layout (at most 100
  * nodes) without saving a stale result.
  */
 useEffect(()=>{
  const generation=++layoutEpoch.current;
  layoutWorker.current?.terminate();layoutWorker.current=null;
  setLayoutError('');
  if(!graph){setLaidOut(emptyLayout());setLayoutPending(false);return;}
  const fallback=()=>{setLaidOut(graphLayout(graph));setLayoutPending(false);};
  let worker:Worker;
  try{worker=new Worker(new URL('./relationLayout.worker.ts',import.meta.url),{type:'module'});}
  catch{setLayoutError('后台布局不可用，已使用受限的本地布局。');fallback();return;}
  layoutWorker.current=worker;setLayoutPending(true);
  const timer=setTimeout(()=>{if(generation!==layoutEpoch.current)return;worker.terminate();setLayoutError('关系图布局超时，已使用受限的本地布局。');fallback();},5000);
  worker.onmessage=(event)=>{
   if(generation!==layoutEpoch.current)return;
   clearTimeout(timer);worker.terminate();
   const data=event.data as {generation:number;positions?:Array<[string,{x:number;y:number}]>;width?:number;height?:number;error?:string};
   if(data.generation!==generation)return;
   if(data.error||!Array.isArray(data.positions)){setLayoutError(data.error??'无法计算关系图布局。');fallback();return;}
   setLaidOut({positions:new Map(data.positions),width:data.width??NODE_W,height:data.height??NODE_H});setLayoutPending(false);
  };
  worker.onerror=()=>{if(generation!==layoutEpoch.current)return;clearTimeout(timer);setLayoutError('后台布局不可用，已使用受限的本地布局。');fallback();};
  worker.postMessage({generation,nodes:graph.nodes,edges:graph.edges});
  return()=>{clearTimeout(timer);worker.terminate();};
 },[graph]);

 const layout=useMemo(()=>{
  if(!saved)return laidOut;
  const positions=new Map(laidOut.positions);
  for(const [id,point] of Object.entries(saved.positions))if(positions.has(id))positions.set(id,point);
  return widthHeight(laidOut,positions);
 },[laidOut,saved]);
 useEffect(()=>{
  const next=readRelationGraphLayout(localStorage,layoutScope,session.profileId,request.schema,request.table);
  setSaved(next);setScale(next?.scale??1);setPan(next?.pan??{x:0,y:0});
 },[layoutScope,session.profileId,request.schema,request.table]);
 const focusId=relationNodeId({schema:request.schema,table:request.table});
 const center=(id:string)=>{const point=layout.positions.get(id);if(!point)return;setPan({x:-point.x*scale+120,y:-point.y*scale+80});};
 const fit=()=>{const viewport=640;setScale(Math.min(1.5,Math.max(.25,Math.min(viewport/Math.max(1,layout.width),480/Math.max(1,layout.height)))));setPan({x:20,y:20});};

 async function expandNode(node:{schema:string|null;table:string;kind:string}){
  const id=relationNodeId(node);
  if(expanding||expanded.has(id)||node.kind!=='table')return;
  const current=++epoch.current;setExpanding(id);setError('');
  try{
   const result=await expandRelationNodes({sessionId:session.id,sessionGeneration:session.generation},[node],{current:()=>mounted.current&&epoch.current===current});
   if(!mounted.current||current!==epoch.current)return;
   setGraph(previous=>previous?mergeRelationGraph(previous,result.graph):result.graph as RelationGraph);
   setStructures(previous=>{const next=new Map(previous);for(const [key,value] of result.structures)next.set(key,value);return next;});
   setExpanded(previous=>new Set([...previous,...(result.graph.expanded??[])]));
   if(result.graph.status!=='complete')setNote(`${statusLabels[result.graph.status]}${result.graph.note?`：${result.graph.note}`:''}`);
  }catch(reason){if(mounted.current&&current===epoch.current)setError(reason instanceof Error?reason.message:'无法展开下一层关系。');}
  finally{if(mounted.current&&epoch.current===current)setExpanding(null);}
 }

 useEffect(()=>{
  if(!graph)return;
  clearTimeout(layoutTimer.current);
  layoutTimer.current=setTimeout(()=>{
   const positions:Record<string,{x:number;y:number}>={};
   for(const node of graph.nodes){const id=relationNodeId(node);const point=layout.positions.get(id);if(point)positions[id]=point;}
   try{writeRelationGraphLayout(localStorage,layoutScope,session.profileId,request.schema,request.table,{positions,scale,pan});}catch{/* Geometry persistence is optional; the graph stays usable. */}
  },500);
  return()=>clearTimeout(layoutTimer.current);
 },[graph,layout,scale,pan,layoutScope,session.profileId,request.schema,request.table]);

 function neighbors(id:string){
  const found=new Set<string>();
  for(const edge of graph?.edges??[]){if(relationNodeId(edge.from)===id)found.add(relationNodeId(edge.to));if(relationNodeId(edge.to)===id)found.add(relationNodeId(edge.from));}
  return found;
 }

 // Cull to the current viewport (with a small margin) and reduce node detail
 // when zoomed out. The graph is bounded, but this keeps a 100-node/300-edge
 // canvas responsive and avoids painting off-screen SVG text.
 const margin=120;
 const visibleLeft=(-pan.x-margin)/scale,visibleTop=(-pan.y-margin)/scale;
 const visibleRight=(VIEW_W-pan.x+margin)/scale,visibleBottom=(VIEW_H-pan.y+margin)/scale;
 const visibleNode=(point:{x:number;y:number})=>point.x<=visibleRight&&point.x+NODE_W>=visibleLeft&&point.y<=visibleBottom&&point.y+NODE_H>=visibleTop;
 const detailVisible=scale>=.55;
 const visibleNodes=(graph?.nodes??[]).flatMap(node=>{const point=layout.positions.get(relationNodeId(node));return point&&visibleNode(point)?[{node,point}]:[];});
 const visibleIds=new Set(visibleNodes.map(item=>relationNodeId(item.node)));
 const visibleEdges=(graph?.edges??[]).filter(edge=>{
  const from=layout.positions.get(relationNodeId(edge.from)),to=layout.positions.get(relationNodeId(edge.to));
  if(!from||!to)return false;
  return visibleIds.has(relationNodeId(edge.from))||visibleIds.has(relationNodeId(edge.to));
 });
 const miniScale=Math.min((MINI_W-MINI_PAD*2)/Math.max(1,layout.width),(MINI_H-MINI_PAD*2)/Math.max(1,layout.height));
 const viewportRect={x:(-pan.x/scale)*miniScale+MINI_PAD,y:(-pan.y/scale)*miniScale+MINI_PAD,w:(VIEW_W/scale)*miniScale,h:(VIEW_H/scale)*miniScale};

 return <Dialog title="关系图" className="database-relation-dialog" onClose={onClose} footer={<><Button onClick={onClose}>关闭</Button>{selected?<Button variant="primary" disabled={!joinPreview(selected,engine).ok} onClick={()=>{const preview=joinPreview(selected,engine);if(preview.ok)onInsertJoin(`SELECT *\n${preview.value.sql}\nWHERE 1=1;`,preview.value.aliases);}}>插入 JOIN 预览</Button>:null}</>}>
  <div className="database-relation">
   <div className="database-relation-toolbar">
    <strong>{request.schema?`${request.schema}.`:''}{request.table}</strong>
    <span className="database-muted">{graph?`${graph.nodes.length}/${RELATION_NODE_LIMIT} 个表 · ${graph.edges.length}/${RELATION_EDGE_LIMIT} 条外键`:'正在读取外键…'}</span>
    <label className="database-relation-scope">范围<input aria-label="关系图 schema 范围" value={scopes.join(', ')} maxLength={256} onChange={event=>setScopes(event.target.value.split(',').map(item=>item.trim()).filter(Boolean).slice(0,8))}/></label>
    <Button variant="ghost" onClick={fit}>适合视图</Button>
    <Button variant="ghost" onClick={()=>center(focusId)}>定位当前表</Button>
    <Button variant="ghost" onClick={()=>setScale(value=>Math.min(2,value+.15))}>放大</Button>
    <Button variant="ghost" onClick={()=>setScale(value=>Math.max(.25,value-.15))}>缩小</Button>
   </div>
   {error?<p className="database-error" role="alert">{error}</p>:null}
   {note?<p className="database-warning" role="status">{note}</p>:null}
   {loading?<p className="database-muted" role="status">正在读取目录与真实外键…</p>:null}
   {layoutPending&&!loading?<p className="database-muted" role="status">正在后台计算关系图布局…</p>:null}
   {layoutError?<p className="database-warning" role="status">{layoutError}</p>:null}
   <div className="database-relation-canvas" role="application" aria-label="数据库关系图" tabIndex={0}
    onPointerDown={event=>{if(event.button!==0)return;drag.current={x:event.clientX,y:event.clientY,px:pan.x,py:pan.y};(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);}}
    onPointerMove={event=>{if(!drag.current)return;setPan({x:drag.current.px+event.clientX-drag.current.x,y:drag.current.py+event.clientY-drag.current.y});}}
    onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
    <svg width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label="数据库表和外键">
     <g transform={`translate(${pan.x} ${pan.y}) scale(${scale})`}>
      {visibleEdges.map(edge=>{
       const from=layout.positions.get(relationNodeId(edge.from));const to=layout.positions.get(relationNodeId(edge.to));
       if(!from||!to)return null;
       const active=selected?.key===edge.key;
       const x1=from.x+NODE_W,y1=from.y+NODE_H/2,x2=to.x,y2=to.y+NODE_H/2;
       const path=`M${x1} ${y1} C${x1+48} ${y1}, ${x2-48} ${y2}, ${x2} ${y2}`;
       return <g key={edge.key} className={active?'is-selected':''} role="button" tabIndex={0} aria-label={`外键 ${edge.foreignKey.name}`} onClick={()=>setSelected(edge)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setSelected(edge);}}}>
        <path d={path} fill="none" stroke="transparent" strokeWidth={18} pointerEvents="stroke"/>
        <path d={path} fill="none" pointerEvents="none" stroke={active?'var(--accent)':'var(--border-strong)'} strokeWidth={active?2.5:1.4}/>
        <circle cx={x1} cy={y1} r={3} fill="var(--accent)"/><circle cx={x2} cy={y2} r={3} fill="var(--accent)"/>
       </g>;
      })}
      {visibleNodes.map(({node,point})=>{
       const id=relationNodeId(node);
       const focus=id===focusId;
       const structure=structures.get(id);
       const related=selected?neighbors(relationNodeId(selected.from)).has(id):false;
       const isExpanded=expanded.has(id);
       return <g key={id} transform={`translate(${point.x} ${point.y})`} className={focus||related?'database-relation-node is-active':'database-relation-node'} role="button" tabIndex={0} aria-label={`${node.table}${isExpanded?'，已展开外键':'，展开一层'}`} onClick={()=>void expandNode(node)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();void expandNode(node);}}}>
        <rect width={NODE_W} height={NODE_H} rx={8} fill="var(--surface-raised)" stroke={focus?'var(--accent)':'var(--border-strong)'} strokeWidth={focus?2:1}/>
        <text x={12} y={detailVisible?24:30} className="database-relation-title">{node.table}</text>
        {detailVisible?<><text x={12} y={44} className="database-relation-meta">{node.schema??'main'} · {structure?`${structure.columns.length} 列 · ${structure.foreignKeys.length} 外键`:loading?'读取中':'无结构'}</text>
        <text x={12} y={62} className="database-relation-meta">{expanding===id?'正在展开…':isExpanded?'已读取外键':'点击展开一层'}</text></>:<text x={12} y={49} className="database-relation-meta">{node.schema??'main'} · 缩小视图</text>}
       </g>;
      })}
     </g>
    </svg>
    <svg className="database-relation-minimap" width={MINI_W} height={MINI_H} viewBox={`0 0 ${MINI_W} ${MINI_H}`} role="img" aria-label="关系图小地图">
     <rect width={MINI_W} height={MINI_H} rx={6} fill="var(--bg-panel)" stroke="var(--border-subtle)"/>
     <g transform={`translate(${MINI_PAD} ${MINI_PAD}) scale(${miniScale})`}>
      {visibleEdges.map(edge=>{const from=layout.positions.get(relationNodeId(edge.from)),to=layout.positions.get(relationNodeId(edge.to));return from&&to?<line key={edge.key} x1={from.x+NODE_W} y1={from.y+NODE_H/2} x2={to.x} y2={to.y+NODE_H/2} stroke="var(--border-strong)" strokeWidth={2/miniScale}/>:null;})}
      {(graph?.nodes??[]).map(node=>{const point=layout.positions.get(relationNodeId(node));return point?<rect key={relationNodeId(node)} x={point.x} y={point.y} width={NODE_W} height={NODE_H} rx={6} fill={relationNodeId(node)===focusId?'var(--accent)':'var(--text-muted)'} opacity={.55}/>:null;})}
      <rect x={viewportRect.x/Math.max(miniScale,.001)-MINI_PAD/miniScale} y={viewportRect.y/Math.max(miniScale,.001)-MINI_PAD/miniScale} width={viewportRect.w/miniScale} height={viewportRect.h/miniScale} fill="none" stroke="var(--accent)" strokeWidth={2/miniScale}/>
     </g>
    </svg>
    {graph&&!graph.edges.length&&!loading?<p className="database-empty">没有可读取的真实外键；同名普通列不会被推断为关系。</p>:null}
   </div>
   {selected?<section className="database-relation-detail" aria-label="选中的外键">
    <h3>{selected.foreignKey.name}</h3>
    <p>{selected.from.schema?`${selected.from.schema}.`:''}{selected.from.table} → {selected.to.schema?`${selected.to.schema}.`:''}{selected.to.table}</p>
    <table className="database-object-table"><thead><tr><th>来源列</th><th>目标列</th></tr></thead><tbody>{selected.foreignKey.columns.map((column,index)=><tr key={column}><td>{column}</td><td>{selected.foreignKey.targetColumns[index]??''}</td></tr>)}</tbody></table>
    <div className="database-relation-actions"><Button variant="ghost" onClick={()=>onOpenRows(selected)}>打开关联行</Button><Button variant="ghost" disabled={!joinPreview(selected,engine).ok} onClick={()=>{const preview=joinPreview(selected,engine);if(preview.ok)void navigator.clipboard?.writeText(preview.value.sql);}}>复制 JOIN 片段</Button></div>
   </section>:null}
   <p className="database-muted">关系来自当前账号可见的真实外键；最多 {RELATION_NODE_LIMIT} 个表 / {RELATION_EDGE_LIMIT} 条边。仅绘制可用范围，截断/权限不足会明确显示。</p>
  </div>
 </Dialog>;
}

