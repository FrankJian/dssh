import type {DatabaseQueryTarget,DatabaseSession,DatabaseSessionHandoff} from '../models/database.ts';

export interface HandoffDeps {
  prepare(target:DatabaseQueryTarget):Promise<DatabaseSessionHandoff>;
  claim(handoffId:string):Promise<DatabaseSessionHandoff>;
  commit(handoffId:string):Promise<DatabaseSession>;
  abort(handoffId:string):Promise<void>;
  /** Opens the target window and waits for its shell to be ready. */
  open(targetWindow:string):Promise<void>;
}

export interface HandoffResult {
  committed:boolean;
  session?:DatabaseSession;
  message?:string;
}

/**
 * Source-side transfer. Ownership changes only after the target window
 * exists, claims the single-use token and commits. Any failure before commit
 * aborts the token; after commit the source must forget the old generation.
 */
export async function transferDatabaseSession(
  source:DatabaseQueryTarget,
  targetWindow:string,
  deps:HandoffDeps,
):Promise<HandoffResult> {
  let handoff:DatabaseSessionHandoff;
  try{
    handoff=await deps.prepare(source);
    if(handoff.targetWindow!==targetWindow)throw new Error("移窗目标窗口不一致。");
  }catch(error){
    return {committed:false,message:message(error)};
  }
  try{
    await deps.open(targetWindow);
    const claimed=await deps.claim(handoff.id);
    if(claimed.id!==handoff.id)throw new Error('移窗交接标识不一致。');
    const session=await deps.commit(handoff.id);
    return {committed:true,session};
  }catch(error){
    // Best-effort abort also covers a target that claimed and then failed.
    // After a committed transfer the backend rejects abort, so a late error
    // cannot move ownership back or resurrect the old generation.
    await deps.abort(handoff.id).catch(()=>{});
    return {committed:false,message:message(error)};
  }
}

function message(error:unknown){return error instanceof Error?error.message:'数据库标签移窗失败，原窗口保留会话。';}
