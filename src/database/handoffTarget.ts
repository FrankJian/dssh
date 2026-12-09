import * as api from '../services/database.ts';
import type {DatabaseSession} from '../models/database.ts';

export interface HandoffTargetApi {
  claimDatabaseHandoff(id:string):Promise<unknown>;
  commitDatabaseHandoff(id:string):Promise<DatabaseSession>;
  abortDatabaseHandoff(id:string):Promise<void>;
}

/** Claim then commit; a commit failure aborts so the source keeps ownership. */
export async function acceptDatabaseHandoff(handoffId:string,deps:HandoffTargetApi=api):Promise<DatabaseSession>{
  await deps.claimDatabaseHandoff(handoffId);
  try{
    return await deps.commitDatabaseHandoff(handoffId);
  }catch(error){
    await deps.abortDatabaseHandoff(handoffId).catch(()=>{});
    throw error;
  }
}
