import type { DatabaseSession } from '../models/database.ts';

export interface DatabaseWindowClosePlan {valid():boolean;cancel():void;commit():Promise<void>}
export interface DatabaseClosePane {identity():unknown;revision():number;busy():boolean;freeze():void;thaw():void}
interface Options {
 list():Promise<DatabaseSession[]>;
 tableOnly?:ReadonlyMap<string,string>;
 panes():ReadonlyMap<string,DatabaseClosePane>;
 allowed():boolean;
 confirm(session:DatabaseSession,transaction:boolean):Promise<boolean>;
 close(session:DatabaseSession,transaction:boolean):Promise<void>;
}
const identity=(sessions:readonly DatabaseSession[])=>sessions.map(s=>`${s.id}:${s.generation}`).sort().join('\n');
const transaction=(session:DatabaseSession)=>session.transactionState!=='idle'&&session.status!=='closed'&&session.status!=='invalidated';
const state=(session:DatabaseSession)=>`${session.status}:${session.transactionState}`;
const checkTask=(session:DatabaseSession)=>{if(session.status==='running'||session.status==='cancelling')throw new Error('数据库会话仍在处理当前任务。请先取消运行中的查询，或等待清理完成后再关闭。');};
/** Collect decisions and freeze drafts without closing any session. Never carries SQL across windows. */
export async function prepareDatabaseWindowClose(options:Options):Promise<DatabaseWindowClosePlan|null>{
 const handles=new Map(options.panes());
 const revisions=new Map([...handles].map(([id,pane])=>[id,pane.revision()]));
 let released=false;
 const cancel=()=>{if(released)return;released=true;for(const pane of handles.values())pane.thaw();};
 const valid=()=>!released&&options.allowed()&&handles.size===options.panes().size&&[...handles].every(([id,pane])=>options.panes().get(id)?.identity()===pane.identity()&&options.panes().get(id)?.revision()===revisions.get(id)&&!options.panes().get(id)?.busy());
 try{
  if(!options.allowed())return null;
  if([...handles.values()].some(pane=>pane.busy()))throw new Error("数据库正在执行或等待确认，请先处理当前任务后关闭窗口。");
  if(!valid())return null;
  // Synchronous freeze precedes asynchronous reads; no new SQL may start during approval.
  for(const pane of handles.values())pane.freeze();
  const sessions=await options.list();
  if(!valid()) {cancel();return null;}
  const tableOnly=options.tableOnly??new Map<string,string>();
  if(sessions.length!==handles.size+tableOnly.size||sessions.some(s=>tableOnly.has(s.id)?tableOnly.get(s.id)!==s.generation:!handles.has(s.id)))throw new Error('数据库会话已变化，请重新确认关闭窗口。');
  for(const session of sessions){checkTask(session);if(!await options.confirm(session,transaction(session))||!valid()){cancel();return null;}}
  return {valid,cancel,commit:async()=>{
   if(!valid())throw new Error('数据库内容已变化，窗口保持打开，请重新确认。');
   const fresh=await options.list();
   if(!valid()||identity(fresh)!==identity(sessions))throw new Error('数据库会话已变化，窗口保持打开，请重新确认。');
   for(const session of fresh){checkTask(session);const old=sessions.find(s=>s.id===session.id)!;if(state(session)!==state(old))throw new Error('数据库事务状态已变化，请重新确认关闭窗口。');}
   for(const session of fresh){if(!valid())throw new Error('数据库关闭准备已取消。');await options.close(session,transaction(session));}
  }};
 }catch(error){cancel();throw error;}
}
