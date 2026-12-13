import * as api from '../services/database.ts';
import type {DatabaseSession} from '../models/database.ts';

export interface HandoffTargetApi {
  claimDatabaseHandoff(id:string):Promise<unknown>;
  getDatabaseHandoffSnapshot(id:string):Promise<string>;
  commitDatabaseHandoff(id:string):Promise<DatabaseSession>;
  abortDatabaseHandoff(id:string):Promise<void>;
}

/** Claim, fetch and stage bounded state before commit; failures preserve the source. */
export async function acceptDatabaseHandoff(handoffId:string,deps:HandoffTargetApi=api,restore:(snapshot:string)=>void|Promise<void>=()=>{throw new Error("数据库工作区尚未准备好。");}):Promise<DatabaseSession>{
  await deps.claimDatabaseHandoff(handoffId);
  try{
    const snapshot=await deps.getDatabaseHandoffSnapshot(handoffId);
    await restore(snapshot);
    return await deps.commitDatabaseHandoff(handoffId);
  }catch(error){
    await deps.abortDatabaseHandoff(handoffId).catch(()=>{});
    throw error;
  }
}
