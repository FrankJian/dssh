import {loadMonaco} from "../../src/sftp/monacoLoader";
import {databaseCapabilitiesFixture} from "../../src/database/capabilities.fixture";
import { StrictMode,useCallback,useRef,useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import {WorkspaceTabStrip,type WorkspaceTabItem} from "../../src/app/WorkspaceTabStrip";
import {AppLayout} from "../../src/app/AppLayout";
import {reconcileWorkspaceTabOrder,moveWorkspaceTab} from "../../src/app/workspaceTabOrder";
import type {DatabaseWorkspaceHandle} from "../../src/database/workspaceBridge";
import { DatabaseWorkspace } from "../../src/database/DatabaseWorkspace";
import { databaseContractFixture } from "../../src/database/contracts.fixture";
import type { DatabaseEngineInfo,DatabaseProfile,DatabaseSpace,DatabaseSession,DatabaseProductionApproval,ConfirmDatabaseApprovalRequest,DatabaseQueryEvent,DatabaseQuerySubscription,SaveDatabaseProfileRequest } from "../../src/models/database";
import "../../src/theme/global.css";

const query=new URLSearchParams(location.search);
document.documentElement.dataset.theme=query.get("theme") ?? "dark";
const initialEngine=query.get("engine")??"postgres";
let capabilityFailure=query.has("capabilitiesError");
const count=query.has("many")?1000:2;
let profiles:DatabaseProfile[]=Array.from({length:count},(_,i)=>({...structuredClone(databaseContractFixture.profile),id:`profile-${i}`,hasPassword:query.has("savedPassword"),config:{...structuredClone(databaseContractFixture.profile.config),engine:initialEngine,name:`Synthetic ${i}`,target:initialEngine==="sqlite"?{kind:"file",path:"/synthetic/preset.sqlite"}:{kind:"network",host:"database.example.test",port:initialEngine==="mysql"||initialEngine==="mariadb"?3306:5432,username:"synthetic",database:"fixture",schema:null,tls:{mode:"verifyFull",caFile:null},sshProfileId:null}}}));
let spaces:DatabaseSpace[]=[{id:"space-1",name:"Synthetic project",color:"#84c6ae",icon:"folder",profileIds:["profile-0"]}];
let sessions:DatabaseSession[]=[];let databaseSessionSequence=0;
const activeFixtureQueries=new Map<string,string>();
const approvals=new Map<string,{snapshot:DatabaseProductionApproval;confirmed:boolean;until:number}>();
const grants=new Map<string,number>();
let finishQuery: (()=>void) | null=null;
const lateMessages:(()=>void)[]=[];
let savedQueries=JSON.parse(localStorage.getItem('dssh.synthetic.database.saved')??'null')??Array.from({length:query.has('manySaved')?1000:1},(_,i)=>({id:`saved-${String(i).padStart(4,'0')}`,spaceId:'space-1',profileId:'profile-0',name:`Synthetic query ${i}`,sql:`SELECT ${77+i};`}));
let historyEntries=Array.from({length:3},(_,i)=>({id:String(3-i),profileId:'profile-0',createdAt:'2026-12-08T10:00:00Z',outcome:'done',elapsedMicros:'42',sql:query.has('historySql')?'SELECT 88;':null}));
let historyEnabled=localStorage.getItem('dssh.synthetic.database.historyEnabled')==='true';
let libraryFailure=query.has('libraryError');
let releaseLibraryBody:(()=>void)|null=null;
const exports=new Map<string,{path:string;overwrite:boolean;data:string;committed:boolean,statuses?:number,cancelled?:boolean}>();
const exportFiles=new Map<string,string>();
const calls:{command:string,args:unknown}[]=[];
Object.assign(window,{databaseFixture:{calls,exports,exportFiles,releaseLibraryBody(){releaseLibraryBody?.();},setLibraryFailure(value:boolean){libraryFailure=value;},setCapabilityFailure(value:boolean){capabilityFailure=value;},emitOld(){lateMessages[0]?.();},invalidateSessions(){for(const session of sessions){session.status="invalidated";session.transactionState="unknown";session.productionLocked=true;}},async setSql(sql:string){const monaco=await loadMonaco();monaco.editor.getModels().find(model=>model.uri.authority==="dssh-database")?.setValue(sql);},async setCursor(line:number,column:number){const monaco=await loadMonaco();const editor=monaco.editor.getEditors().find(item=>item.getModel()?.uri.authority==="dssh-database");editor?.setPosition({lineNumber:line,column});editor?.focus();},async triggerSuggest(){const monaco=await loadMonaco();const editor=monaco.editor.getEditors().find(item=>item.getModel()?.uri.authority==="dssh-database");editor?.trigger("test","editor.action.triggerSuggest",{});},expireGrant(){grants.clear();approvals.clear();}}});
mockIPC((command,args:Record<string,unknown>)=>{
  calls.push({command,args});
  switch(command) {
    case 'database_get_sql_history_enabled':return historyEnabled;
    case 'database_set_sql_history_enabled':historyEnabled=Boolean(args.enabled);localStorage.setItem('dssh.synthetic.database.historyEnabled',String(historyEnabled));return;
    case 'database_clear_history':historyEntries=[];return;
    case 'database_list_saved_queries':
    case 'database_list_history':{
      const request=args.request as {profileId:string|null;search:string;cursor:string|null;limit:number};
      const items=(command==='database_list_saved_queries'?savedQueries:historyEntries).filter((item:any)=>(!request.profileId||item.profileId===request.profileId)&&(command==='database_list_saved_queries'?item.name.toLowerCase().includes(request.search.toLowerCase()):'synthetic 0 done'.includes(request.search.toLowerCase()))&&(!request.cursor||(command==='database_list_saved_queries'?item.id>request.cursor:Number(item.id)<Number(request.cursor))));
      const page=items.slice(0,request.limit);return {items:page.map((item:any)=>{const {sql,...metadata}=item;return command==='database_list_history'?{...metadata,hasSql:sql!==null}:metadata;}),nextCursor:items.length>request.limit?page.at(-1)?.id:null};
    }
    case 'database_get_saved_query':if(libraryFailure)throw {code:'database_library_store',message:'合成查询库读取失败。'};if(query.has('delayLibraryBody'))return new Promise(resolve=>{releaseLibraryBody=()=>resolve(savedQueries.find((item:any)=>item.id===args.id));});return savedQueries.find((item:any)=>item.id===args.id);
    case 'database_get_history_entry':return historyEntries.find((item:any)=>item.id===args.id);
    case 'database_save_query':{if(libraryFailure)throw {code:'database_query_limit',message:'合成收藏保存失败，内容保留。'};const item=args.query;savedQueries=[...savedQueries.filter((saved:any)=>saved.id!==(item as any).id),item].sort((a:any,b:any)=>a.id.localeCompare(b.id));localStorage.setItem('dssh.synthetic.database.saved',JSON.stringify(savedQueries));return;}
    case 'database_delete_saved_query':savedQueries=savedQueries.filter((item:any)=>item.id!==args.id);localStorage.setItem('dssh.synthetic.database.saved',JSON.stringify(savedQueries));return;
    case "plugin:dialog|open":return "/synthetic/selected.sqlite";
    case "plugin:dialog|save":return query.has("exportCancel")?null:"/synthetic/export.csv";
    case "database_export_begin": {
      const path=args.path as string;const overwrite=Boolean(args.overwrite);
      if(query.has("exportExists")&&!overwrite)throw {code:"database_export_exists",message:"目标文件已存在；请确认覆盖或选择其他路径。"};
      if(!overwrite&&exportFiles.has(path))throw {code:"database_export_exists",message:"目标文件已存在；请确认覆盖或选择其他路径。"};
      const id=`export-${exports.size+1}`;exports.set(id,{path,overwrite,data:"",committed:false});return id;
    }
    case "database_export_append": {
      const task=exports.get(args.exportId as string);if(!task)throw {code:"database_export_missing",message:"导出任务不存在。"};
      if(query.has("exportFail"))throw {code:"database_export_io",message:"合成磁盘写入失败，原文件未替换。"};
      const append=()=>{task.data+=args.data as string;return task.data.length;};
      if(query.has("exportSlow"))return new Promise(resolve=>setTimeout(()=>resolve(append()),20));
      return append();
    }
    case "database_export_finish": {
      const task=exports.get(args.exportId as string);if(!task)throw {code:"database_export_missing",message:"导出任务不存在。"};
      return task.data.length;
    }
    case "database_export_commit": {
      const id=args.exportId as string;const task=exports.get(id);if(!task)throw {code:"database_export_missing",message:"导出任务不存在。"};
      exportFiles.set(task.path,task.data);exports.delete(id);return task.data.length;
    }
    case "database_export_cancel": exports.delete(args.exportId as string);return true;
    case "database_export_start_full": {
      const request=args.request as {sql:string;format:"csv"|"jsonl";path:string;overwrite:boolean};
      if(query.has("fullExportWrite"))throw {code:"database_export_sql",message:"全量导出只接受单条明确的只读查询。"};
      if(request.path.startsWith("/nope"))throw {code:"database_export_io",message:"合成磁盘写入失败，原文件未替换。"};
      if(!request.overwrite&&exportFiles.has(request.path))throw {code:"database_export_exists",message:"目标文件已存在；请确认覆盖或选择其他路径。"};
      const id=`full-export-${exports.size+1}`;
      const data=request.format==="csv"?"id,value\r\n1,alpha\r\n2,beta\r\n":`{"id":"1","value":"alpha"}\n{"id":"2","value":"beta"}\n`;
      exports.set(id,{path:request.path,overwrite:request.overwrite,data,committed:false});
      return {id,rows:"0",bytes:"0",done:false,cancelled:false,message:null};
    }
    case "database_export_status": {
      const task=exports.get(args.exportId as string);
      if(!task)throw {code:"database_export_missing",message:"导出任务不存在。"};
      if(query.has("fullExportSlow")){
        const statuses=task.statuses??0;task.statuses=statuses+1;
        if(statuses<20)return {id:args.exportId,rows:String(statuses*1000),bytes:String(statuses*4096),done:false,cancelled:false,message:null};
      }
      exportFiles.set(task.path,task.data);exports.delete(args.exportId as string);
      return {id:args.exportId,rows:"2",bytes:String(task.data.length),done:true,cancelled:false,message:null};
    }
    case "database_export_cancel_full": {
      const task=exports.get(args.exportId as string);
      if(task)task.cancelled=true;
      return true;
    }
    case "database_list_capabilities":return structuredClone(databaseCapabilitiesFixture.slice(0,4));
    case "database_get_capabilities":{
      if(capabilityFailure)throw {code:"database_capability",message:"合成连接能力读取失败。"};
      const target=args.target as {sessionId:string};const session=sessions.find(s=>s.id===target.sessionId);const profile=profiles.find(p=>p.id===session?.profileId);
      const info:DatabaseEngineInfo=structuredClone(databaseCapabilitiesFixture.find(info=>info.capabilities.engine===profile?.config.engine)??databaseCapabilitiesFixture[4]);
      info.serverVersion=({postgres:"17.synthetic",mysql:"8.4.synthetic",mariadb:"11.4.synthetic",sqlite:"3.synthetic"} as Record<string,string>)[info.capabilities.engine]??null;
      info.cancellation=query.has("noCancel")?"permissionRequired":"available";info.capabilities.supportsCancel=!query.has("noCancel");info.capabilities.supportsExplain=true;info.capabilities.supportsExplainAnalyze=info.capabilities.engine!=="sqlite";return info;
    }
    case "database_list_profiles":return profiles;
    case "database_list_spaces":return spaces;
    case "database_list_sessions":return structuredClone(sessions);
    case "list_ssh_profiles":return [];
    case "database_save_profile": {
      if(query.has("saveError"))throw {code:"database_storage",message:"合成保存失败，输入已保留。"};
      const request=args.request as SaveDatabaseProfileRequest;
      if(!request.config.name || (request.config.target.kind==="network"?!request.config.target.host:!request.config.target.path.startsWith("/")))throw {code:"database_invalid_config",message:"请填写名称和主机。"};
      const profile:DatabaseProfile={...structuredClone(databaseContractFixture.profile),id:request.id ?? `saved-${profiles.length}`,revision:"2",config:request.config,hasPassword:request.password.action==="replace"};
      profiles=[...profiles.filter(p=>p.id!==profile.id),profile];
      return {profile,credentialCleanupPending:query.has("cleanup")};
    }
    case "database_test_connection":return {elapsedMicros:"1200",tlsVerified:true,tunneled:false};
    case "database_catalog": {
      const request=args.request as {query:{section:string;object:string|null}};
      const cell=(text:string|null)=>({text,truncated:false});
      const page=(columns:string[],rows:{text:string|null;truncated:boolean}[][],status='complete')=>({cacheVersion:'7',status,columns,rows,next:null,visibleOnly:true,note:null});
      switch(request.query.section){
        case 'schemas':return page(['name'],[[cell('public')],[cell('sales')],[cell('main')]]);
        case 'objects':{
          if(query.has('emptyObjects'))return page(['name','kind'],[]);
          if(query.has('relationLarge')){
            if(request.query.schema==='sales')return page(['name','kind'],[[cell('customers'),cell('table')]]);
            return page(['name','kind'],Array.from({length:100},(_,index)=>[cell(`large_${String(index).padStart(3,'0')}`),cell('table')]));
          }
          if(request.query.schema==='sales')return page(['name','kind'],[[cell('customers'),cell('table')]]);
          return page(['name','kind'],[[cell('orders'),cell('table')],[cell('order_view'),cell('view')]]);
        }
        case 'columns':return page(['name','ordinal','type','not_null','default_value','pk','hidden'],[[cell('id'),cell('1'),cell('integer'),cell('true'),cell(null),cell('1'),cell('0')],[cell('name'),cell('2'),cell('text'),cell('false'),cell(null),cell('0'),cell('0')]]);
        case 'indexes':return page(['index_name','is_unique','is_primary','is_valid','position','column_name','is_key','descending','nulls_first','expression','predicate','definition'],[[cell('orders_pkey'),cell('true'),cell('true'),cell('true'),cell('1'),cell('id'),cell('true'),cell('false'),cell('false'),cell(null),cell(null),cell('CREATE UNIQUE INDEX orders_pkey ON orders(id)')]]);
        case 'foreignKeys':{
          if(query.has('relationEmpty'))return page(['constraint_name','position','column_name','target_schema','target_table','target_column','validated'],[]);
          if(query.has('relationCrossSchema'))return page(['constraint_name','position','column_name','target_schema','target_table','target_column','validated'],[[cell('orders_customer'),cell('1'),cell('customer_id'),cell('sales'),cell('customers'),cell('id'),cell('true')]]);
          if(query.has('relationLarge')){
            const table=String(request.query.object??'');
            const number=Number(table.slice('large_'.length));
            const target=(offset:number)=>`large_${String((number+offset)%100).padStart(3,'0')}`;
            return page(['constraint_name','position','column_name','target_schema','target_table','target_column','validated'],[
              [cell(`${table}_a`),cell('1'),cell('a'),cell('public'),cell(target(1)),cell('id'),cell('true')],
              [cell(`${table}_b`),cell('1'),cell('b'),cell('public'),cell(target(2)),cell('id'),cell('true')],
              [cell(`${table}_c`),cell('1'),cell('c'),cell('public'),cell(target(3)),cell('id'),cell('true')],
              [cell(`${table}_d`),cell('1'),cell('d'),cell('public'),cell(target(4)),cell('id'),cell('true')],
            ]);
          }
          return page(['constraint_name','position','column_name','target_schema','target_table','target_column','validated'],[[cell('orders_parent'),cell('1'),cell('id'),cell('public'),cell('parent'),cell('id'),cell('true')]]);
        }
        case 'ddl':return page([],[]);
        default:throw new Error('unexpected catalog section');
      }
    }
    case "database_browse": {
      const request=args.request as {table:string;limit:number;offset:number;count:boolean;columns:string[];filters:{column:string;op:string;value:string|null}[];sorts:{column:string;direction:string}[];after:(string|null)[]|null};
      if(query.has('browseError'))throw {code:'database_browse_result',message:'合成表浏览失败。'};
      if(query.has('browseSlow')){return new Promise((_,reject)=>{setTimeout(()=>reject({code:'database_browse_cancelled',message:'表浏览计数已取消。'}),4000);});}
      // Real browse requests use either a keyset cursor or a bounded OFFSET.
      const first=!request.after&&request.offset===0;
      const all=first
       ?[[{text:'1',truncated:false},{text:"x');DROP TABLE orders;--",truncated:false}],[{text:'2',truncated:false},{text:null,truncated:false}]]
       :[[{text:'3',truncated:false},{text:'alpha',truncated:false}]];
      const rows=all.map(row=>row.slice(0,request.columns.length));
      return {mode:'offset',offset:first?0:2,columns:request.columns,rows,hasMore:first,next:first?request.sorts.map(()=>'2'):null,count:request.count?'2':null,live:true,note:'实时分页，不是一致快照。'};
    }
    case "database_cancel_browse":return true;
    case "database_browse_state":return query.has('browseState')?{schema:'public',table:'orders'}:null;
    case "database_save_browse_state":return;
    case "database_save_space": {if(query.has("spaceSaveError"))throw {code:"database_storage",message:"合成空间保存失败。"};const space=args.space as DatabaseSpace;spaces=spaces.filter(s=>s.id!==space.id);spaces.splice(Math.min(Number(args.position),spaces.length),0,space);return;}
    case "database_delete_space":spaces=spaces.filter(s=>s.id!==args.id);return;
    case "database_delete_profile":profiles=profiles.filter(p=>p.id!==args.id);return false;
    case "database_retry_credential_cleanup":return false;
    case "database_open_session": {
      const r=args.request as {profileId:string;expectedRevision:string};
      const session:DatabaseSession={...structuredClone(databaseContractFixture.session),id:`session-${databaseSessionSequence++}`,profileId:r.profileId,profileRevision:r.expectedRevision,transactionState:query.has("transaction")?"open":"idle"};sessions.push(session);return structuredClone(session);
    }


    case "database_production_status": {
      const target=args.target as {sessionId:string};const remaining=Math.max(0,Math.ceil(((grants.get(target.sessionId)??0)-performance.now())/1000));
      return {production:profiles.find(profile=>profile.id===sessions.find(session=>session.id===target.sessionId)?.profileId)?.config.environment==="production",locked:remaining===0,remainingSeconds:remaining||null,writeTransaction:false,auditIncomplete:false,context:{database:"fixture",currentUser:"synthetic",currentSchema:"public",searchPath:"public"}};
    }
    case "database_prepare_approval": {
      const request=args.request as {target:{sessionId:string;sessionGeneration:string};sql:string};
      // Mirror the backend classifier: plain EXPLAIN is a read; an actual-plan
      // analysis inherits the explained statement's side effects.
      const normalized=request.sql.trim().toLowerCase();
      const analyzed=/^explain\s*(\([^)]*analyze[^)]*\)|analyze\b)/.test(normalized);
      const read=normalized.startsWith("select")||(!analyzed&&normalized.startsWith("explain"));
      if(read)return null;
      if(query.has("approvalReject"))throw {code:"database_production_locked",message:"生产连接已锁定，本次 SQL 包含写入或无法确认的语句。"};
      const session=sessions.find(s=>s.id===request.target.sessionId)!;const profile=profiles.find(p=>p.id===session.profileId)!;
      const snapshot:DatabaseProductionApproval={approvalId:crypto.randomUUID(),target:request.target,profileId:profile.id,profileRevision:profile.revision,config:profile.config,sql:request.sql,statementCount:1,risks:/^\s*(update|delete)/i.test(request.sql)&&!request.sql.toLowerCase().includes("where")?["missingWhere"]:/^\s*(drop|alter|truncate)/i.test(request.sql)?["destructiveDdl"]:[],expiresInSeconds:query.has("approvalExpired")?0:60,unlockRequired:(grants.get(session.id)??0)<=performance.now(),context:{database:"fixture",currentUser:"synthetic",currentSchema:"public",searchPath:"public"}};
      approvals.set(snapshot.approvalId,{snapshot,confirmed:false,until:performance.now()+60000});return snapshot;
    }
    case "database_confirm_approval": {
      const request=args.request as ConfirmDatabaseApprovalRequest;const pending=approvals.get(request.approvalId);
      if(!pending || pending.until<=performance.now() || pending.confirmed || request.target.sessionGeneration!==pending.snapshot.target.sessionGeneration)throw {code:"database_approval_invalid",message:"审批已失效，请重新确认。"};
      const unlocked=(grants.get(request.target.sessionId)??0)>performance.now();
      if((!unlocked || request.scope.kind==="timed") && request.connectionName!==pending.snapshot.config.name)throw {code:"database_approval_invalid",message:"连接名不一致。"};
      if(query.has("auditError"))throw {code:"database_history_store",message:"授权记录保存失败，未发送 SQL。"};
      if(request.scope.kind==="timed")grants.set(request.target.sessionId,performance.now()+request.scope.seconds*1000);
      if(request.scope.kind==="once")grants.delete(request.target.sessionId);
      pending.confirmed=true;return;
    }
    case "database_discard_approval":approvals.delete(args.approvalId as string);return;
    case "database_relock": {const target=args.target as {sessionId:string};grants.delete(target.sessionId);for(const [id,p]of approvals)if(p.snapshot.target.sessionId===target.sessionId)approvals.delete(id);return;}
    case "database_execute_query": {
      const r=args.request as {target:{sessionId:string;sessionGeneration:string};sql:string;approvalId:string|null};
      if (!r.sql.trim().toLowerCase().startsWith("select")) {
        const pending=approvals.get(r.approvalId??"");approvals.delete(r.approvalId??"");
        if(!pending?.confirmed || pending.snapshot.sql!==r.sql || pending.snapshot.target.sessionId!==r.target.sessionId || pending.until<=performance.now())throw {code:"database_production_locked",message:"生产操作需要逐次审批。"};
      }
      const identity:DatabaseQuerySubscription={queryId:`query-${calls.length}`,sessionId:r.target.sessionId,sessionGeneration:r.target.sessionGeneration,subscriptionGeneration:crypto.randomUUID(),ownerWindow:"main"};
      const events=args.events as {onmessage:(event:DatabaseQueryEvent)=>void};
      activeFixtureQueries.set(identity.sessionId,identity.queryId);const currentSession=sessions.find(session=>session.id===identity.sessionId);if(currentSession)currentSession.status="running";
      const send=(body:DatabaseQueryEvent["body"])=>{if(body.kind==="finished"&&activeFixtureQueries.get(identity.sessionId)===identity.queryId&&currentSession){currentSession.status=body.outcome==="unknown"?"invalidated":"ready";currentSession.transactionState=body.transactionState;}events.onmessage({query:identity,body});};
      send({kind:"queued"});send({kind:"started"});
      lateMessages.push(()=>{send({kind:"message",statementIndex:0,message:"STALE MUST NOT SHOW"});send({kind:"columns",resultSetId:"stale",columns:[{name:"stale",typeName:"text",nullable:null,origin:null}]});send({kind:"finished",outcome:"unknown",rowsRead:"999999",elapsedMicros:"1",truncation:null,transactionState:"unknown",failure:null});});
      if(query.has("messages"))for(let i=0;i<1000;i++)send({kind:"message",statementIndex:0,message:`synthetic message ${i} <script>plain text</script>`});
      const originColumns=query.has('relationRow')?[
       {name:'id',typeName:'int8',nullable:null,origin:{schema:'public',table:'orders',column:'id'}},
       ...Array.from({length:99},(_,i)=>({name:`column_${i+1}`,typeName:'text',nullable:null,origin:null})),
      ]:Array.from({length:100},(_,i)=>({name:`column_${i}`,typeName:i===0?"int8":"text",nullable:null,origin:null}));
      send({kind:"columns",resultSetId:"1",columns:originColumns});
      finishQuery=()=>send({kind:"finished",outcome:"cancelled",rowsRead:"0",elapsedMicros:"1000",truncation:null,transactionState:"idle",failure:null});
      if(!r.sql.trim().toLowerCase().startsWith("select")) {send({kind:"affected",statementIndex:0,rowsAffected:"3"});send({kind:"finished",outcome:"done",rowsRead:"0",elapsedMicros:"1000",truncation:null,transactionState:"idle",failure:null});return identity;}
      if(!query.has("hold")) {
        for(let block=0;block<50;block++)send({kind:"batch",resultSetId:"1",sequence:String(block+1),batch:{rowCount:200,columns:Array.from({length:100},(_,col)=>{
          const values=Array.from({length:200},(_,row)=>col===0?String(9007199254740993n+BigInt(block*200+row)):query.has("details")&&block===0&&row===0&&col===1?'{"integer":9007199254740993,"text":"<img src=x onerror=alert(1)>"}':`r${block*200+row}:c${col}`);
          let end=0;const ends=values.map(value=>end+=value.length);
          const truncated=Array(25).fill(0);
          if(query.get("truncation")==="valueLimit"&&block===0&&col===1)truncated[0]=1;
          return {valueKind:col===0?"integer":"text",data:btoa(values.join("")),ends,nulls:Array(25).fill(0),truncated};
        })}});
        send({kind:"affected",statementIndex:0,rowsAffected:"10000"});
        if(query.has("multi")){send({kind:"columns",resultSetId:"2",columns:[{name:"second",typeName:"text",nullable:null,origin:null}]});send({kind:"batch",resultSetId:"2",sequence:"51",batch:{rowCount:1,columns:[{valueKind:"text",data:btoa("second-result"),ends:[13],nulls:[0],truncated:[0]}]}});send({kind:"affected",statementIndex:1,rowsAffected:"1"});}
        const outcome=query.get("outcome")==="unknown"?"unknown":query.get("outcome")==="failed"?"failed":"done";
        const truncation=query.get("truncation")==="valueLimit"?"valueLimit":null;
        send({kind:"finished",outcome,rowsRead:"10000",elapsedMicros:"12345",truncation,transactionState:outcome==="unknown"?"unknown":"idle",failure:outcome==="failed"?{code:"database_sql_syntax",message:"合成语句执行失败。"}:null});
      }
      return identity;
    }
    case "database_acknowledge_batch":return;
    case "database_cancel_query":finishQuery?.();return true;
    case "database_get_session": {const target=args.target as {sessionId:string};return structuredClone(sessions.find(session=>session.id===target.sessionId));}
    case "database_rollback_and_close":sessions=sessions.filter(session=>session.id!==(args.target as {sessionId:string}).sessionId);return {rollbackConfirmed:!query.has("rollbackUnknown"),auditIncomplete:query.has("auditError")};
    case "database_close_session":sessions=sessions.filter(session=>session.id!==(args.target as {sessionId:string}).sessionId);return;
    default:throw new Error(`unexpected fixture command ${command}`);
  }
});
document.body.style.margin="0";
function UnifiedFixture(){
 const workspace=useRef<DatabaseWorkspaceHandle|null>(null);const [tabs,setTabs]=useState<WorkspaceTabItem[]>([]);const [surface,setSurface]=useState('database');const [order,setOrder]=useState<string[]>([]);const [dock,setDock]=useState<'right'|'bottom'>('right');const [panelWidth,setPanelWidth]=useState(300);const [panelHeight,setPanelHeight]=useState(240);
 const preparedClose=useRef<Awaited<ReturnType<DatabaseWorkspaceHandle['prepareWindowClose']>>>(null);
 Object.assign(window,{databaseWindowFixture:{async prepare(){setSurface('database');preparedClose.current=await workspace.current!.prepareWindowClose();return !!preparedClose.current;},valid(){return preparedClose.current?.valid()??false;},cancel(){workspace.current?.cancelWindowClose();preparedClose.current=null;},async commit(){try{await preparedClose.current!.commit();}finally{preparedClose.current?.cancel();preparedClose.current=null;}},detach(id:string){workspace.current?.beginDetach(id);},abortDetach(id:string){workspace.current?.abortDetach(id);},forget(id:string){workspace.current?.forget(id);}}});
 const changed=useCallback((next:WorkspaceTabItem[])=>setTabs(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next),[]);
 const all:WorkspaceTabItem[]=[{id:'terminal-synthetic',kind:'local',icon:'terminalTool',title:'Terminal',renameValue:'Terminal',active:surface==='terminal'},{id:'sftp-synthetic',kind:'sftp',icon:'folder',title:'SFTP',renameValue:'SFTP',active:surface==='sftp'},...tabs.map(tab=>({...tab,active:surface==='database'&&tab.active}))];const ids=reconcileWorkspaceTabOrder(order,all);all.sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
 const select=(tab:WorkspaceTabItem)=>{if(tab.kind==='database'){setSurface('database');workspace.current?.select(tab.id);}else setSurface(tab.kind==='sftp'?'sftp':'terminal');};
 return <AppLayout titleBar={<div className="titlebar"><WorkspaceTabStrip tabs={all} onSelect={select} onDuplicate={tab=>{setSurface('database');workspace.current?.duplicate(tab.id);}} onRename={(tab,title)=>workspace.current?.rename(tab.id,title)} onClose={tab=>{setSurface('database');workspace.current?.select(tab.id);void workspace.current?.close(tab.id);}} onCloseMany={async selected=>{for(const tab of selected)await workspace.current?.close(tab.id);}} onReorder={(source,target,side)=>setOrder(moveWorkspaceTab(ids,source,target,side))} onDetach={()=>{throw new Error('database detach must not be offered');}}/></div>} activityBar={null} sidebar={null} sidebarVisible={false} sidebarWidth={0} onSidebarWidthChange={()=>{}} rightPanelWidth={panelWidth} onRightPanelWidthChange={setPanelWidth} panelHeight={panelHeight} onPanelHeightChange={setPanelHeight} panelPosition={dock} rightPanel={<div data-testid="assistant-instance"><button onClick={()=>setDock(value=>value==='right'?'bottom':'right')}>移动助手</button><textarea aria-label="助手草稿" defaultValue="Keep assistant draft"/></div>} main={<><div hidden={surface!=='terminal'} data-testid="terminal-instance">Synthetic terminal</div><div hidden={surface!=='sftp'} data-testid="sftp-instance">Synthetic SFTP</div><DatabaseWorkspace ref={workspace} onTabsChange={changed} active={surface==='database'} sidebarVisible={false} layoutScope={query.get('scope')??'main'}/></>}/>;
}
createRoot(document.getElementById("root")!).render(<StrictMode>{query.has('unified')?<UnifiedFixture/>:<div style={{height:"100vh",display:"flex"}}><DatabaseWorkspace active sidebarVisible layoutScope={query.get('scope')??'main'}/></div>}</StrictMode>);
