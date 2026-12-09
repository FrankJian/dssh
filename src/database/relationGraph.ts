import type {DatabaseCatalogPage} from '../models/databaseCatalog.ts';
import type {DatabaseQueryTarget} from '../models/database.ts';
import * as api from '../services/database.ts';
import {catalogObjects,catalogStructure,type CatalogForeignKey,type CatalogObject} from './catalogView.ts';

export const RELATION_NODE_LIMIT = 100;
export const RELATION_EDGE_LIMIT = 300;
export const RELATION_TABLE_LIMIT = 200;

export interface RelationNode {schema:string|null;table:string;kind:string}
export interface RelationEdge {key:string;from:RelationNode;to:RelationNode;foreignKey:CatalogForeignKey}
export interface RelationGraph {
  nodes:RelationNode[];
  edges:RelationEdge[];
  status:'complete'|'truncated'|'permissionRequired'|'unsupported'|'unavailable';
  note:string|null;
  /** Nodes whose own foreign keys were read in this load. */
  expanded?:string[];
}
export interface RelationScope {schema:string|null;tables:CatalogObject[];status:RelationGraph['status'];note:string|null;truncated:boolean}

export function relationNodeId(node:Pick<RelationNode,'schema'|'table'>){return `${node.schema??''}\u0000${node.table}`;}
export function sameRelationNode(a:Pick<RelationNode,'schema'|'table'>,b:Pick<RelationNode,'schema'|'table'>){return a.schema===b.schema&&a.table===b.table;}

/** Union schemas and object pages without exceeding the palette/graph budget. */
export function relationScopeFromPages(pages:ReadonlyArray<{schema:string|null;page:DatabaseCatalogPage}>):RelationScope {
  const seen=new Set<string>();
  const tables:CatalogObject[]=[];
  let status:RelationGraph['status']='complete';
  let note:string|null=null;
  let truncated=false;
  for(const {schema,page} of pages){
    if(page.status==='permissionRequired'||page.status==='unsupported'||page.status==='unavailable'){
      if(status==='complete')status=page.status;
    }
    if(page.status==='truncated')truncated=true;
    note??=page.note;
    for(const object of catalogObjects(page)){
      if(tables.length>=RELATION_TABLE_LIMIT){truncated=true;break;}
      const id=`${schema??''}\u0000${object.name}`;
      if(seen.has(id))continue;
      seen.add(id);
      tables.push(object);
    }
  }
  if(truncated&&status==='complete')status='truncated';
  return {schema:pages[0]?.schema??null,tables,status,note,truncated};
}

export interface RelationCatalogLookup {
  catalog(request:Parameters<typeof api.getDatabaseCatalog>[0]):Promise<DatabaseCatalogPage>;
}

const defaultLookup:RelationCatalogLookup={catalog:api.getDatabaseCatalog};

/**
 * Reads only the object pages and structural pages needed for one graph. The
 * caller supplies the selected schemas; no query scans table rows. A
 * structural failure is retained on that node instead of silently drawing a
 * confirmed relation from names alone.
 */
export async function loadRelationGraph(
  target:DatabaseQueryTarget,
  scopes:ReadonlyArray<string|null>,
  options:{current():boolean;signal?:AbortSignal;lookup?:RelationCatalogLookup;roots?:ReadonlyArray<Pick<RelationNode,'schema'|'table'>>;depth?:number},
):Promise<{graph:RelationGraph;structures:Map<string,ReturnType<typeof catalogStructure>>;scopeStatus:RelationGraph['status']}> {
  const lookup=options.lookup??defaultLookup;
  const structures=new Map<string,ReturnType<typeof catalogStructure>>();
  const nodes=new Map<string,RelationNode>();
  const edges=new Map<string,RelationEdge>();
  /** A node is "known" when its foreign keys were read; unknown nodes are
   * materialized targets that a user may expand later. */
  const known=new Set<string>();
  const expanded:string[]=[];
  const roots=options.roots;
  const depth=Math.max(1,Math.min(8,options.depth??1));
  let status:RelationGraph['status']='complete';
  let note:string|null=null;
  let truncated=false;
  if(roots?.length){
    // Level expansion starts from the current table and adds only its real
    // neighbors. No schema-wide object scan is performed for a node expansion.
    for(const root of roots){
      if(nodes.size>=RELATION_NODE_LIMIT)break;
      nodes.set(relationNodeId(root),{schema:root.schema,table:root.table,kind:'table'});
    }
  }else{
    for(const schema of scopes.slice(0,8)){
      if(!options.current()||options.signal?.aborted)break;
      if(nodes.size>=RELATION_NODE_LIMIT){truncated=true;break;}
      let page:DatabaseCatalogPage;
      try{
        page=await lookup.catalog({target,query:{section:'objects',schema,object:null,search:'',after:null,limit:RELATION_TABLE_LIMIT},refresh:false});
      }catch{continue;}
      if(!options.current()||options.signal?.aborted)return {graph:{nodes:[],edges:[],status:'unavailable',note:null},structures,scopeStatus:status};
      if(page.status==='permissionRequired'||page.status==='unsupported'||page.status==='unavailable'){
        if(status==='complete')status=page.status;
        note??=page.note;
        continue;
      }
      if(page.status==='truncated')truncated=true;
      note??=page.note;
      // Schema mode seeds the object list but still has to read each table's
      // real foreign keys; seeing an object name is not proof of a relation.
      for(const object of catalogObjects(page)){
        if(nodes.size>=RELATION_NODE_LIMIT){truncated=true;break;}
        const node={schema,table:object.name,kind:object.kind};
        nodes.set(relationNodeId(node),node);
      }
    }
  }
  let frontier=[...nodes.values()].filter(node=>!known.has(relationNodeId(node)));
  for(let level=0;level<depth;level++){
    if(!frontier.length||!options.current()||options.signal?.aborted)break;
    const next:RelationNode[]=[];
    for(const node of frontier){
      if(!options.current()||options.signal?.aborted)break;
      if(edges.size>=RELATION_EDGE_LIMIT){truncated=true;break;}
      const id=relationNodeId(node);
      if(known.has(id))continue;
      known.add(id);
      let foreignKeys:DatabaseCatalogPage;
      let columns:DatabaseCatalogPage|null=null;
      let indexes:DatabaseCatalogPage|null=null;
      let ddl:DatabaseCatalogPage|null=null;
      try{
        foreignKeys=await lookup.catalog({target,query:{section:'foreignKeys',schema:node.schema,object:node.table,search:'',after:null,limit:200},refresh:false});
        columns=await lookup.catalog({target,query:{section:'columns',schema:node.schema,object:node.table,search:'',after:null,limit:200},refresh:false});
        indexes=await lookup.catalog({target,query:{section:'indexes',schema:node.schema,object:node.table,search:'',after:null,limit:200},refresh:false});
        ddl=await lookup.catalog({target,query:{section:'ddl',schema:node.schema,object:node.table,search:'',after:null,limit:200},refresh:false});
      }catch{
        if(!options.current()||options.signal?.aborted)break;
        continue;
      }
      if(!options.current()||options.signal?.aborted)break;
      const structure=catalogStructure(columns,indexes,foreignKeys,ddl,true);
      structures.set(id,structure);
      expanded.push(id);
      if(structure.status==='permissionRequired'||structure.status==='unavailable'||structure.status==='unsupported'){
        if(status==='complete')status=structure.status;
        note??=structure.note;
      }
      for(const foreignKey of structure.foreignKeys){
        const toSchema=foreignKey.targetSchema||node.schema;
        const to:RelationNode={schema:toSchema,table:foreignKey.targetTable,kind:'table'};
        const toId=relationNodeId(to);
        if(!nodes.has(toId)){
          if(nodes.size>=RELATION_NODE_LIMIT){truncated=true;continue;}
          nodes.set(toId,to);
        }
        if(!known.has(toId)&&!next.some(item=>relationNodeId(item)===toId))next.push(to);
        if(edges.size>=RELATION_EDGE_LIMIT){truncated=true;break;}
        const key=`${id}:${foreignKey.name}`;
        edges.set(key,{key,from:node,to,foreignKey});
      }
    }
    frontier=next;
  }
  if(truncated&&status==='complete')status='truncated';
  return {graph:{nodes:[...nodes.values()],edges:[...edges.values()],status,note,expanded},structures,scopeStatus:status};
}

/** Merge an incremental one-level expansion without removing existing nodes. */
export function mergeRelationGraph(
  current:RelationGraph,
  addition:RelationGraph,
):RelationGraph {
  const nodes=new Map(current.nodes.map(node=>[relationNodeId(node),node]));
  for(const node of addition.nodes){
    if(nodes.size>=RELATION_NODE_LIMIT&&!nodes.has(relationNodeId(node)))continue;
    nodes.set(relationNodeId(node),node);
  }
  const edges=new Map(current.edges.map(edge=>[edge.key,edge]));
  for(const edge of addition.edges){
    if(edges.size>=RELATION_EDGE_LIMIT&&!edges.has(edge.key))continue;
    edges.set(edge.key,edge);
  }
  const expanded=[...new Set([...(current.expanded??[]),...(addition.expanded??[])])];
  const rank={complete:0,truncated:1,unsupported:2,unavailable:3,permissionRequired:4} as const;
  const status=rank[addition.status]>rank[current.status]?addition.status:current.status;
  const truncated=status==='truncated'||nodes.size>=RELATION_NODE_LIMIT||edges.size>=RELATION_EDGE_LIMIT;
  return {nodes:[...nodes.values()],edges:[...edges.values()],status:truncated&&status==='complete'?'truncated':status,note:addition.note??current.note,expanded};
}

/**
 * Expands exactly the selected nodes by one level. The caller merges the
 * returned nodes and edges into the current graph; a stale generation is
 * discarded by the UI before merging.
 */
export async function expandRelationNodes(
  target:DatabaseQueryTarget,
  nodes:ReadonlyArray<RelationNode>,
  options:{current():boolean;signal?:AbortSignal;lookup?:RelationCatalogLookup},
):Promise<{graph:RelationGraph;structures:Map<string,ReturnType<typeof catalogStructure>>;scopeStatus:RelationGraph['status']}>{
  const roots=nodes.filter(node=>node.kind==='table').slice(0,8);
  if(!roots.length)return {graph:{nodes:[],edges:[],status:'complete' as const,note:null,expanded:[]},structures:new Map<string,ReturnType<typeof catalogStructure>>(),scopeStatus:'complete' as const};
  const lookup=options.lookup??defaultLookup;
  const structures=new Map<string,ReturnType<typeof catalogStructure>>();
  const edges=new Map<string,RelationEdge>();
  const nodesById=new Map<string,RelationNode>();
  const expanded:string[]=[];
  let status:RelationGraph['status']='complete';
  let note:string|null=null;
  let truncated=false;
  for(const root of roots){
    const id=relationNodeId(root);
    nodesById.set(id,{schema:root.schema,table:root.table,kind:'table'});
    let foreignKeys:DatabaseCatalogPage;
    let columns:DatabaseCatalogPage|null=null;
    let indexes:DatabaseCatalogPage|null=null;
    let ddl:DatabaseCatalogPage|null=null;
    try{
      foreignKeys=await lookup.catalog({target,query:{section:'foreignKeys',schema:root.schema,object:root.table,search:'',after:null,limit:200},refresh:false});
      columns=await lookup.catalog({target,query:{section:'columns',schema:root.schema,object:root.table,search:'',after:null,limit:200},refresh:false});
      indexes=await lookup.catalog({target,query:{section:'indexes',schema:root.schema,object:root.table,search:'',after:null,limit:200},refresh:false});
      ddl=await lookup.catalog({target,query:{section:'ddl',schema:root.schema,object:root.table,search:'',after:null,limit:200},refresh:false});
    }catch{
      if(!options.current()||options.signal?.aborted)return {graph:{nodes:[],edges:[],status:'unavailable',note:null,expanded:[]},structures,scopeStatus:status};
      continue;
    }
    if(!options.current()||options.signal?.aborted)return {graph:{nodes:[],edges:[],status:'unavailable',note:null,expanded:[]},structures,scopeStatus:status};
    const structure=catalogStructure(columns,indexes,foreignKeys,ddl,true);
    structures.set(id,structure);expanded.push(id);
    if(structure.status==='permissionRequired'||structure.status==='unavailable'||structure.status==='unsupported'){
      if(status==='complete')status=structure.status;
      note??=structure.note;
    }
    for(const foreignKey of structure.foreignKeys){
      const to:RelationNode={schema:foreignKey.targetSchema||root.schema,table:foreignKey.targetTable,kind:'table'};
      const toId=relationNodeId(to);
      if(nodesById.size>=RELATION_NODE_LIMIT&&!nodesById.has(toId)){truncated=true;continue;}
      nodesById.set(toId,to);
      if(edges.size>=RELATION_EDGE_LIMIT){truncated=true;break;}
      const key=`${id}:${foreignKey.name}`;
      edges.set(key,{key,from:{schema:root.schema,table:root.table,kind:'table'},to,foreignKey});
    }
  }
  if(truncated&&status==='complete')status='truncated';
  return {graph:{nodes:[...nodesById.values()],edges:[...edges.values()],status,note,expanded},structures,scopeStatus:status};
}

export interface GraphLayout {positions:Map<string,{x:number;y:number} >;width:number;height:number}
const NODE_WIDTH=196,NODE_GAP_X=96,NODE_GAP_Y=56;

/**
 * Deterministic layered layout, suitable for running in a worker. It ignores
 * nodes without edges in the rank calculation so a wide, mostly unrelated
 * scope does not force thousands of rows.
 */
export function layoutRelationGraph(graph:Pick<RelationGraph,'nodes'|'edges'>,signal?:{aborted:boolean}):GraphLayout {
 if(signal?.aborted)throw new DOMException('关系图布局已取消。','AbortError');
  const ids=new Set(graph.nodes.map(relationNodeId));
  const rank=new Map<string,number>();
  for(const node of graph.nodes)rank.set(relationNodeId(node),0);
  const edges=graph.edges.filter(edge=>ids.has(relationNodeId(edge.from))&&ids.has(relationNodeId(edge.to)));
  for(let pass=0;pass<Math.min(12,graph.nodes.length);pass++){
    if(signal?.aborted)throw new DOMException('关系图布局已取消。','AbortError');
    let changed=false;
    for(const edge of edges){
      const from=relationNodeId(edge.from),to=relationNodeId(edge.to);
      const next=Math.min(24,(rank.get(from)??0)+1);
      if(next>(rank.get(to)??0)){rank.set(to,next);changed=true;}
    }
    if(!changed)break;
  }
  const rows=new Map<number,RelationNode[]>();
  for(const node of graph.nodes){
    const level=rank.get(relationNodeId(node))??0;
    const row=rows.get(level)??[];
    row.push(node);
    rows.set(level,row);
  }
  const positions=new Map<string,{x:number;y:number}>();
  let width=0,height=0;
  const levels=[...rows.keys()].sort((a,b)=>a-b);
  for(const level of levels){
    const row=(rows.get(level)??[]).sort((a,b)=>relationNodeId(a).localeCompare(relationNodeId(b)));
    row.forEach((node,index)=>{const x=level*(NODE_WIDTH+NODE_GAP_X);const y=index*(72+NODE_GAP_Y);positions.set(relationNodeId(node),{x,y});width=Math.max(width,x+NODE_WIDTH);height=Math.max(height,y+72);});
  }
  return {positions,width:Math.max(width,NODE_WIDTH),height:Math.max(height,72)};
}

export interface JoinPreview {
  sql:string;
  aliases:{left:string;right:string};
}

const quote=(engine:string,name:string)=>engine==='mysql'||engine==='mariadb'?`\`${name.replace(/`/g,'``')}\``:`"${name.replace(/"/g,'""')}"`;

/**
 * Generates a preview from the real foreign key only. All column pairs must be
 * present and ordered; missing pairs reject instead of guessing a subset.
 */
export function joinPreview(
  edge:Pick<RelationEdge,'from'|'to'|'foreignKey'>,
  engine:string,
  existingAliases:ReadonlySet<string>=new Set(),
):{ok:true;value:JoinPreview}|{ok:false;message:string} {
  const {from,to,foreignKey}=edge;
  if(!foreignKey.columns.length||foreignKey.columns.length!==foreignKey.targetColumns.length){
    return {ok:false,message:'外键列信息不完整，不能生成 JOIN。'};
  }
  const aliases=new Set([...existingAliases].map(alias=>alias.toLowerCase()));
  const base=(from.table.replace(/[^A-Za-z0-9_]/g,'_').toLowerCase()||'left');
  const targetBase=(to.table.replace(/[^A-Za-z0-9_]/g,'_').toLowerCase()||'right');
  const unique=(seed:string)=>{let value=seed||'t';let index=2;while(aliases.has(value))value=`${seed}${index++}`;aliases.add(value);return value;};
  let left=unique(base);
  let right=unique(targetBase==='left'?`${targetBase}_join`:(targetBase===left?`${targetBase}_join`:targetBase));
  if(existingAliases.has(left))left=unique(base);
  const table=(node:RelationNode)=>node.schema?`${quote(engine,node.schema)}.${quote(engine,node.table)}`:quote(engine,node.table);
  const conditions=foreignKey.columns.map((column,index)=>`${left}.${quote(engine,column)} = ${right}.${quote(engine,foreignKey.targetColumns[index])}`);
  return {ok:true,value:{sql:`FROM ${table(from)} AS ${left}\nJOIN ${table(to)} AS ${right} ON ${conditions.join(' AND ')}`,aliases:{left,right}}};
}

export interface AssociatedRowFilter {
  target:RelationNode;
  filters:{column:string;value:string}[];
  params:ReadonlyArray<string>;
}

/** Only complete, non-null key values become bound filters; never raw SQL. */
export function associatedRowFilter(
  edge:Pick<RelationEdge,'from'|'to'|'foreignKey'>,
  originOrValues:Pick<RelationNode,'schema'|'table'>|ReadonlyArray<string>,
  originColumns?:ReadonlyArray<string|null>,
):{ok:true;value:AssociatedRowFilter}|{ok:false;message:string} {
  const origin:Pick<RelationNode,'schema'|'table'>=Array.isArray(originOrValues)?edge.from:originOrValues as Pick<RelationNode,'schema'|'table'>;
  const values:ReadonlyArray<string|null>=Array.isArray(originOrValues)?originOrValues as ReadonlyArray<string>:(originColumns??[]);
  const {foreignKey}=edge;
  if(!foreignKey.columns.length||foreignKey.columns.length!==foreignKey.targetColumns.length)return {ok:false,message:'复合外键不完整，无法跳转关联行。'};
  if(!sameRelationNode(origin,edge.from))return {ok:false,message:'结果行来源与这条外键不一致。'};
  if(values.length!==foreignKey.columns.length)return {ok:false,message:'结果行不包含完整外键值。'};
  const params:string[]=[];
  const filters:{column:string;value:string}[]=[];
  for(let index=0;index<foreignKey.columns.length;index++){
    const value=values[index];
    if(value===null)return {ok:false,message:'外键值包含 NULL，无法定位关联行。'};
    filters.push({column:foreignKey.targetColumns[index],value});
    params.push(value);
  }
  return {ok:true,value:{target:edge.to,filters,params}};
}

export interface ResultOrigin {
  origin:{schema:string;table:string;column:string}|null;
}

/**
 * Locates complete foreign-key values from one result row. Only exact, non-
 * truncated, non-NULL cells count. Expression/aggregate columns have no
 * origin and therefore cannot be used to guess the source table.
 */
export function resultForeignKeyValues(
  columns:ReadonlyArray<ResultOrigin>,
  row:ReadonlyArray<{value:string;isNull:boolean;truncated:boolean}|null>,
  foreignKey:Pick<CatalogForeignKey,'columns'>,
  schema:string|null,
):{ok:true;origin:RelationNode;values:string[]}|{ok:false;message:string} {
  const values:string[]=[];
  let origin:RelationNode|null=null;
  for(const column of foreignKey.columns){
    const index=columns.findIndex(item=>item.origin?.column===column&&(!schema||item.origin.schema===schema));
    if(index<0)return {ok:false,message:'结果行不包含完整外键列来源。'};
    const cell=row[index];
    if(!cell||cell.isNull)return {ok:false,message:'外键值为 NULL，无法定位关联行。'};
    if(cell.truncated)return {ok:false,message:'外键值仅为截断预览，无法可靠跳转。'};
    const columnOrigin=columns[index].origin!;
    const node={schema:columnOrigin.schema,table:columnOrigin.table,kind:'table'};
    if(origin&&!sameOriginNode(origin,node))return {ok:false,message:'结果行的外键列来自不同对象，无法合并。'};
    origin=node;
    values.push(cell.value);
  }
  return origin?{ok:true,origin,values}:{ok:false,message:'没有可用的外键来源。'};
}

const sameOriginNode=(a:RelationNode,b:RelationNode)=>a.schema===b.schema&&a.table===b.table;
