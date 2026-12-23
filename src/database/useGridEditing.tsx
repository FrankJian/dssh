import {useEffect,useRef,useState} from 'react';
import type {DatabaseQueryTarget,DatabaseQuerySubscription} from '../models/database';
import type {GridEditRequest} from '../models/databaseEdit';
import {Dialog} from '../ui/Dialog';
import {Button} from '../ui/Button';
import {DatabaseResultStore,type Cell} from './resultStore';
import {catalogStructure,type CatalogStructure} from './catalogView';
import {editableResultSource,originalGridRow,gridEditBytes,type PendingGridRow} from './gridEditing';
import * as api from '../services/database';

const editLimitMessage="每次最多编辑 100 行、1 MiB，请先提交或还原。";

export interface GridCellEdit {row:number;column:number;value:string;mode:string;changed:boolean}
export type GridEditingStore=Pick<DatabaseResultStore,"sets"|"submittedSql"|"terminal"|"cell"|"rowCells">;
export interface GridEditingOptions {structure?:CatalogStructure;source?:{schema:string;table:string};target:DatabaseQueryTarget;engine:string;enabled:boolean;onPendingChange(count:number,busy:boolean):void;refresh():void}
export function useGridEditing(store:GridEditingStore,setId:string,active:boolean,options:GridEditingOptions|undefined){
 const set=store.sets.get(setId);
 const source=options?.source??editableResultSource(store.submittedSql,set?.columns??[]);
 const sourceKey=source?JSON.stringify(source):'';
 const [structure,setStructure]=useState<CatalogStructure|null>(options?.structure??null);
 const [rows,setRows]=useState<PendingGridRow[]>([]);const rowRef=useRef(rows);rowRef.current=rows;
 const [busy,setBusy]=useState(false);const working=useRef(false);
 const [error,setError]=useState('');
 const [uncertain,setUncertain]=useState(false);
 const [edit,setEditState]=useState<GridCellEdit|null>(null);
 const editRef=useRef(edit);
 function setEdit(value:GridCellEdit|null){editRef.current=value;setEditState(value); }
 const [review,setReview]=useState<{request:GridEditRequest;sql:string}|null>(null);
 const executionEpoch=useRef(0);
 const mounted=useRef(true);const subscription=useRef<DatabaseQuerySubscription|null>(null);
 const callbacks=useRef(options);callbacks.current=options;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;const query=subscription.current;if(query)void api.cancelDatabaseQuery(query).catch(()=>{});};},[]);
 useEffect(()=>{callbacks.current?.onPendingChange(rows.length,busy||!!edit);},[rows.length,busy,!!edit]);
 useEffect(()=>{
  if(!active||!sourceKey||structure||store.terminal?.outcome!=='done'||!options?.enabled)return;
  let live=true;const target=options.target;const scope=JSON.parse(sourceKey) as {schema:string;table:string};
  const query={schema:scope.schema,object:scope.table,search:'',after:null,limit:200};
  void Promise.all(['columns','indexes'].map(section=>api.getDatabaseCatalog({target,query:{...query,section:section as 'columns'|'indexes'},refresh:false}))).then(([columns,indexes])=>{
   if(!live)return;const metadata=catalogStructure(columns,indexes,null,null,true);
   if(columns.status==='complete'&&indexes.status==='complete'&&!columns.next&&!indexes.next&&!columns.rows.flat().some(cell=>cell.truncated)&&!indexes.rows.flat().some(cell=>cell.truncated))setStructure(metadata);
  }).catch(()=>{});
  return()=>{live=false;};
 },[active,sourceKey,structure,store.terminal?.outcome,options?.enabled]);
 function pending(next:PendingGridRow[]){
  next.sort((left,right)=>left.row-right.row);
  if(next.length>100||gridEditBytes(next)>1024*1024){setError(editLimitMessage);return false;}
  rowRef.current=next;setRows(next);callbacks.current?.onPendingChange(next.length,working.current);setError('');return true;
 }
 const eligible=!!source&&!!structure?.primaryKey.length&&!!set&&structure.primaryKey.every(name=>set.columns.some(col=>col.origin?.column===name));
 const enabled=eligible&&!!options?.enabled&&!busy&&!uncertain;
 const original=(row:number)=>originalGridRow(set!.columns,store.rowCells(setId,row)??[],structure!.primaryKey);
 const metadata=(column:number)=>structure?.columns.find(col=>col.name===set?.columns[column]?.origin?.column);
 const generated=(column:number)=>{
  const col=metadata(column);return !!col&&(col.generated||!!col.identity||/auto_increment/i.test(col.extra)||(options?.engine==='sqlite'&&structure?.primaryKey.length===1&&col.primaryPosition>0&&col.type.toLowerCase()==='integer'));
 };
 const inserted=rows.filter(item=>item.change.kind==='insert').map(item=>item.row);
 function cell(row:number,column:number):Cell|null {
  const item=rows.find(item=>item.row===row);const name=set?.columns[column]?.origin?.column;
  const field=item?.change.values.find(field=>field.column===name);
  if(field)return {value:field.value??'',isNull:field.value===null,truncated:false,binary:false};
  if(item?.change.kind==='insert'){
   const col=metadata(column);const automatic=generated(column);
   return {value:automatic?'<generated>':col?.defaultValue!==null&&col?.defaultValue!==undefined?'<default>':'<null>',isNull:false,truncated:false,binary:false};
  }
  return store.cell(setId,row,column);
 }
 function add(){if(!enabled||!set)return;const id=Math.max(set.rows-1,...rowRef.current.map(item=>item.row))+1;pending([...rowRef.current,{row:id,change:{kind:'insert',values:[],original:[]}}]);}
 function prepareEdit(row:number,column:number):GridCellEdit|null{
  if(!enabled)return null;
  try{
   const col=metadata(column);if(!col||generated(column))throw new Error('生成列由数据库填写。');
   const item=rowRef.current.find(item=>item.row===row);if(item?.change.kind==='delete')return null;
   if(item?.change.kind!=='insert')original(row);
   const value=cell(row,column);if(!value||value.binary||value.truncated)throw new Error('此值无法安全编辑。');
   const fresh=item?.change.kind==='insert'&&!item.change.values.some(field=>field.column===col.name);
   setError('');return {row,column,value:fresh||value.isNull?'':value.value,mode:fresh?(col.defaultValue===null?'null':'default'):value.isNull?'null':'text',changed:false};
  }catch(reason){setError(reason instanceof Error?reason.message:'无法编辑此值。');return null;}
 }
 function openEdit(row:number,column:number){const next=prepareEdit(row,column);if(next)setEdit(next);}
 function changeEdit(value:string){if(editRef.current)setEdit({...editRef.current,value,mode:'text',changed:true});}
 function cancelEdit(){setEdit(null);setError('');}
 function stageEdit(edit:GridCellEdit):boolean {
  if(!enabled||!set)return false;
  if(!edit.changed){setEdit(null);return true;}
  try{
   const col=metadata(edit.column)!;const previous=rowRef.current.find(item=>item.row===edit.row);
   const change=previous?.change??{kind:'update' as const,values:[],original:original(edit.row)};
   let values=change.values.filter(field=>field.column!==col.name);
   if(edit.mode==='default'&&change.kind!=='insert')throw new Error('现有行请选择具体值或 NULL。');
   if(edit.mode!=='default')values=[...values,{column:col.name,value:edit.mode==='null'?null:edit.value}];
   if(change.kind==='update')values=values.filter(field=>change.original.find(value=>value.column===field.column)?.value!==field.value);
   const next=rowRef.current.filter(item=>item.row!==edit.row);
   if(values.length||change.kind==='insert')next.push({row:edit.row,change:{...change,values}});
   if(pending(next)){setEdit(null);return true;}return false;
  }catch(reason){setError(reason instanceof Error?reason.message:'无法保存待提交值。');return false;}
 }
 function saveEdit(){return editRef.current?stageEdit(editRef.current):true;}
 function setCellMode(row:number,column:number,mode:'null'|'default'|'text'){const next=prepareEdit(row,column);if(next)stageEdit({...next,mode,value:mode==='text'?'':next.value,changed:true});}
 function removeRows(selected:Iterable<number>){if(!enabled)return;try{if(!saveEdit())return;const ids=new Set(selected);const next=rowRef.current.filter(item=>!ids.has(item.row));if(next.length+[...ids].filter(row=>rowRef.current.find(item=>item.row===row)?.change.kind!=='insert').length>100)throw new Error(editLimitMessage);for(const row of ids){const previous=rowRef.current.find(item=>item.row===row);if(previous?.change.kind!=='insert')next.push({row,change:{kind:'delete',values:[],original:previous?.change.original??original(row)}});}pending(next);}catch(reason){setError(reason instanceof Error?reason.message:'无法删除所选行。');}}
 function remove(row:number){removeRows([row]);}
 function reset(row?:number){if(busy)return;if(row===undefined||editRef.current?.row===row)setEdit(null);pending(row===undefined?[]:rowRef.current.filter(item=>item.row!==row));}
 async function preview(){
  if(!options||!source||!enabled||working.current)return;
  if(!saveEdit()||!rowRef.current.length)return;
  working.current=true;setBusy(true);setError('');
  try{const request:GridEditRequest={target:options.target,...source,changes:rowRef.current.map(item=>item.change)};const sql=await api.prepareDatabaseGridEdit(request);if(mounted.current)setReview({request,sql});}
  catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'无法准备更改。');}
  finally{working.current=false;if(mounted.current)setBusy(false);}
 }
 async function execute(request:GridEditRequest){
  const version=++executionEpoch.current;
  const result=await new Promise<'done'>((resolve,reject)=>{
   void api.executeDatabaseGridEdit(request,event=>{
    if(!mounted.current||executionEpoch.current!==version||event.query.sessionId!==request.target.sessionId||event.query.sessionGeneration!==request.target.sessionGeneration)return;
    if(subscription.current&&subscription.current.queryId!==event.query.queryId)return;
    subscription.current=event.query;
    if(event.body.kind==='batch'){void api.acknowledgeDatabaseBatch({query:event.query,resultSetId:event.body.resultSetId,sequence:event.body.sequence});return;}
    if(event.body.kind==='finished'){executionEpoch.current++;subscription.current=null;if(event.body.outcome==='unknown')setUncertain(true);event.body.outcome==='done'?resolve('done'):reject(new Error(event.body.failure?.message??(event.body.outcome==='unknown'?'写入结果未知，请检查数据库后再操作。':'提交未完成，更改已保留。')));}
   }).then(query=>{if(!mounted.current)void api.cancelDatabaseQuery(query).catch(()=>{});else if(executionEpoch.current===version&&!subscription.current)subscription.current=query;}).catch(reject);
  });
  if(result==='done'&&mounted.current){
   // Clear committed drafts before readiness checks: a status failure must not offer replay.
   pending([]);setReview(null);
   // Finished precedes final credit cleanup. Poll readiness, never replay the write.
   let ready=false;
   try{for(let attempt=0;attempt<100&&mounted.current;attempt++){
    const session=await api.getDatabaseSession(request.target);
    if(session.status==='ready'){ready=true;break;}
    if(session.status!=='running'&&session.status!=='cancelling')break;
    await new Promise(resolve=>setTimeout(resolve,20));
   }}catch{/* The write already completed; leave a status warning without retaining replayable changes. */}
   if(!mounted.current)return;
   working.current=false;setBusy(false);callbacks.current?.onPendingChange(0,false);if(ready)callbacks.current?.refresh();else setError('写入已完成，会话尚未就绪，请稍后手动刷新。');}
 }
 async function submit(){
  if(!review||working.current||uncertain)return;working.current=true;setBusy(true);setError('');
  try{
   await execute(review.request);
  }catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'提交失败，更改已保留。');}
  finally{working.current=false;if(mounted.current)setBusy(false);}
 }
 useEffect(()=>{if(!active){setReview(null);if(saveEdit())setEdit(null);}},[active]);
 const dialogs=<>
  {active&&review?<Dialog title="预览待提交更改" busy={busy} onClose={()=>setReview(null)} className="database-grid-review" footer={<><Button disabled={busy} onClick={()=>setReview(null)}>取消</Button><Button variant="primary" disabled={busy||uncertain} onClick={()=>void submit()}>提交 {rows.length} 行更改</Button></>}>
   <textarea aria-label="待提交 SQL" readOnly value={review.sql}/>{error?<p role="alert" className="database-error">{error}</p>:null}
  </Dialog>:null}

 </>;
 return {enabled,eligible,busy,rows,inserted,cell,metadata,editor:edit,changeEdit,saveEdit,cancelEdit,setCellMode,hasChanges:!!rows.length||!!edit?.changed,primary:structure?.primaryKey??[],error,add,edit:openEdit,remove,removeRows,reset,preview,dialogs};
}
