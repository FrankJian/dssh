import type {DatabaseHandoffStatus,DatabaseQueryTarget,DatabaseSession,DatabaseSessionHandoff} from '../models/database.ts';
import type {DetachedWorkspace} from '../models/workspace.ts';

export interface DetachSourceDeps {
  listSessions():Promise<readonly DatabaseSession[]>;
  prepare(target:DatabaseQueryTarget):Promise<DatabaseSessionHandoff>;
  abort(handoffId:string):Promise<void>;
  open(request:{title:string;handoffId:string;profileName:string;tabTitle:string}):Promise<DetachedWorkspace>;
  /** Resolves after the target window claimed and committed the handoff. */
  status(handoffId:string):Promise<DatabaseHandoffStatus>;
}

const COMMIT_TIMEOUT_MS=30_000;

/**
 * Polls the backend token until the target commits. The target performs
 * claim/commit after its shell loads; the source must not remove its tab
 * earlier or a target failure would leave the session owned by a hidden tab.
 */
export async function waitForHandoffCommit(
  _handoffId:string,
  status:()=>Promise<DatabaseHandoffStatus>,
  options:{timeoutMs?:number;intervalMs?:number}={},
):Promise<void> {
  const deadline=Date.now()+(options.timeoutMs??COMMIT_TIMEOUT_MS);
  const interval=options.intervalMs??120;
  for(;;){
    const current=await status();
    if(current.state==="committed")return;
    if(current.state==="missing")throw new Error("数据库移窗交接已失效，原标签保留。");
    if(current.state==="expired")throw new Error("数据库移窗交接已过期，原标签保留。");
    if(Date.now()>=deadline)throw new Error("等待目标窗口完成移窗超时，原标签保留。");
    await new Promise(resolve=>setTimeout(resolve,interval));
  }
}

/**
 * Source-window side of moving an idle SQL tab. The target window loads,
 * claims and commits; only then does the source forget its local tab. A
 * failure before the window exists aborts the token and keeps the tab.
 */
export async function detachDatabaseTab(
  sessionId:string,
  title:string,
  running:boolean,
  deps:DetachSourceDeps,
  options:{timeoutMs?:number;intervalMs?:number}={},
):Promise<{ok:true;workspace:DetachedWorkspace}|{ok:false;message:string}> {
  if(running)return {ok:false,message:"数据库标签仍有运行任务，请先取消或等待完成。"};
  let live:DatabaseSession|undefined;
  try{
    live=(await deps.listSessions()).find(item=>item.id===sessionId);
  }catch(error){
    return {ok:false,message:message(error)};
  }
  if(!live)return {ok:false,message:"数据库会话已不可用，原标签保留。"};
  let handoff:DatabaseSessionHandoff;
  try{
    handoff=await deps.prepare({sessionId,sessionGeneration:live.generation});
  }catch(error){
    return {ok:false,message:message(error)};
  }
  try{
    const workspace=await deps.open({title,handoffId:handoff.id,profileName:live.profileId,tabTitle:title});
    await waitForHandoffCommit(handoff.id,()=>deps.status(handoff.id),options);
    return {ok:true,workspace};
  }catch(error){
    await deps.abort(handoff.id).catch(()=>{});
    return {ok:false,message:message(error)};
  }
}

function message(error:unknown){return error instanceof Error?error.message:"数据库标签移窗失败，原标签保留。";}
