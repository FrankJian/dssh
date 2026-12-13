import type {DatabaseWindowClosePlan} from './windowClose';
import type {WorkspaceTabItem} from '../app/WorkspaceTabStrip';
import type {DatabaseProfile,DatabaseSession} from '../models/database';
/** Tab descriptors contain presentation metadata only; snapshots are transient. */
export interface DatabaseWorkspaceHandle {
 prepareWindowClose():Promise<DatabaseWindowClosePlan|null>;
 cancelWindowClose():void;
 select(id:string):void;
 rename(id:string,title:string):void;
 close(id:string):Promise<void>;
 duplicate(id:string):void;
 openProfile(id:string):Promise<void>;
 editProfile(id:string):Promise<void>;
 /** Freeze a pane before transfer; a failed handoff reuses the same tab. */
 beginDetach(id:string):string;
 stageHandoff(text:string):void;
 completeHandoff(session:DatabaseSession):void;
 /** Restore a pane in the source window after the target window failed. */
 abortDetach(id:string):void;
 /** Stop source events and remove the tab after ownership moved. */
 forget(id:string):void;
 paletteAction(action:"run"|"script"|"current"|"cancel"|"explain"|"save"|"export"):void;
 editSession(sessionId:string):void;
 openPaletteItem(kind:"object"|"saved"|"history",id:string,source?:{sessionId?:string;schema?:string|null;table?:string}):Promise<void>;
 reload():void;
}
export const databaseTabId=(sessionId:string)=>`database:${sessionId}`;
export function databaseSessionId(tabId:string){return tabId.startsWith('database:')?tabId.slice(9):null;}
export function databaseWorkspaceTabs(sessions:readonly DatabaseSession[],profiles:readonly DatabaseProfile[],titles:Readonly<Record<string,string>>,dirty:ReadonlySet<string>,running:Readonly<Record<string,boolean>>,selected:string,active:boolean):WorkspaceTabItem[]{
 return sessions.map(session=>{const profile=profiles.find(profile=>profile.id===session.profileId);const title=titles[session.id]??profile?.config.name??'SQL';const busy=running[session.id]??session.status==='running';return {id:databaseTabId(session.id),kind:'database',icon:'database',title:`${title}${dirty.has(session.id)?' •':''}`,renameValue:title,sourceLabel:profile?.config.name??'配置已删除',active:active&&selected===session.id,running:busy,detachable:!busy&&session.status==='ready'&&session.transactionState==='idle'};});
}
