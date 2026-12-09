import type {PaletteItem} from "../app/CommandPalette.ts";
import type {DatabaseProfile,DatabaseQueryTarget,DatabaseSession} from "../models/database.ts";
import type {CatalogObject} from "./catalogView.ts";
import type {DatabaseCatalogPage} from "../models/databaseCatalog.ts";
import * as api from "../services/database.ts";
import {databaseEngineAvailable} from "./engineInfo.ts";

export interface DatabasePaletteSource {
  profiles: ReadonlyArray<DatabaseProfile>;
  sessions: ReadonlyArray<DatabaseSession>;
  spaces: ReadonlyArray<{id:string;name:string;profileIds:string[]}>;
  selectedSessionId:string;
  objects: ReadonlyArray<{session:DatabaseSession;schema:string|null;objects:ReadonlyArray<CatalogObject>}>;
  saved: ReadonlyArray<{id:string;spaceId:string;profileId:string;name:string}>;
  history: ReadonlyArray<{id:string;profileId:string;createdAt:string;outcome:string;hasSql:boolean}>;
  engineInfos: ReadonlyArray<import("../models/database.ts").DatabaseEngineInfo>;
}

export interface DatabasePaletteActions {
  open(): void;
  connect(profile:DatabaseProfile):void;
  edit(profile:DatabaseProfile):void;
  selectSession(session:DatabaseSession):void;
  run(action:"run"|"script"|"current"|"cancel"|"explain"|"save"|"export"):void;
  openObject(session:DatabaseSession,schema:string|null,table:string):void;
  openSaved(id:string,session?:DatabaseSession):void;
  openHistory(id:string,session?:DatabaseSession):void;
}

const source=(profile:DatabaseProfile|undefined,schema?:string|null)=>{
  const target=profile?.config.target;
  const database=target?.kind==="network"?target.database:target?.path??"";
  return [profile?.config.name??"已失效连接",database,schema??""].filter(Boolean).join(" / ");
};

/** Presentation-only palette entries. Selecting an object opens a draft; it never runs SQL. */
export function databasePaletteItems(sourceData:DatabasePaletteSource,actions:DatabasePaletteActions):PaletteItem[]{
  const profiles=new Map(sourceData.profiles.map(profile=>[profile.id,profile]));
  const sessionsByProfile=new Map<string,DatabaseSession>();
  for(const session of sourceData.sessions){
    const current=sessionsByProfile.get(session.profileId);
    if(!current||session.id===sourceData.selectedSessionId)sessionsByProfile.set(session.profileId,session);
  }
  const items:PaletteItem[]=[
    {id:"database:open",label:"打开数据库工作区",hint:"数据库",icon:"database",keywords:"database sql 数据库 工作区",run:actions.open},
  ];
  for(const profile of sourceData.profiles){
    items.push({id:`database:connect:${profile.id}`,label:`连接数据库：${profile.config.name}`,hint:source(profile),icon:"database",
      searchPriority:2,keywords:`connect open 连接 ${profile.config.name} ${profile.config.engine}`,run:()=>actions.connect(profile)});
    items.push({id:`database:edit:${profile.id}`,label:`编辑数据库连接：${profile.config.name}`,hint:source(profile),icon:"edit",
      searchPriority:-1,keywords:`edit 编辑 ${profile.config.name}`,run:()=>actions.edit(profile)});
  }
  const session=sourceData.sessions.find(item=>item.id===sourceData.selectedSessionId);
  if(session){
    const profile=profiles.get(session.profileId);
    const label=profile?.config.name??"SQL 会话";
    const commands:[("run"|"script"|"current"|"cancel"|"explain"|"save"|"export"),string,string][]=[
      ["run","运行 SQL 选区或当前语句","run execute 运行 当前 选区"],
      ["script","运行整个 SQL 脚本","run script 运行 脚本"],
      ["current","仅运行光标所在语句","current statement 当前 语句"],
      ["cancel","取消数据库查询","cancel stop 取消 停止"],
      ["explain","查看当前语句执行计划","explain plan 计划 分析"],
      ["save","保存当前 SQL 为收藏","save bookmark 收藏"],
      ["export","导出当前已加载结果","export csv jsonl 导出"],
    ];
    for(const [action,text,keywords] of commands){
      items.push({id:`database:${action}:${session.id}`,label:`${text}：${label}`,hint:"数据库动作 · 当前会话",icon:"database",
        searchPriority:1,keywords:`${keywords} ${label}`,run:()=>actions.run(action)});
    }
  }
  for(const session of sourceData.sessions){
    const profile=profiles.get(session.profileId);
    items.push({id:`database:session:${session.id}`,label:`切换 SQL 标签：${profile?.config.name??"数据库会话"}`,hint:source(profile),icon:"database",
      searchPriority:-1,keywords:`switch tab 标签 ${profile?.config.name??""}`,run:()=>actions.selectSession(session)});
  }
  let objectsAdded=0;
  for(const group of sourceData.objects){
    const profile=profiles.get(group.session.profileId);
    for(const object of group.objects.slice(0,100)){
      if(objectsAdded>=200)break;
      items.push({id:`database:object:${group.session.id}:${group.schema??""}:${object.name}`,label:`打开表：${group.schema?`${group.schema}.`:""}${object.name}`,hint:source(profile,group.schema),icon:"database",
        searchPriority:1,keywords:`table view object ${object.kind} ${object.name} ${group.schema??""}`,run:()=>actions.openObject(group.session,group.schema,object.name)});
      objectsAdded++;
    }
    if(objectsAdded>=200)break;
  }
  for(const saved of sourceData.saved){
    const profile=profiles.get(saved.profileId);
    const session=sessionsByProfile.get(saved.profileId);
    items.push({id:`database:saved:${saved.id}`,label:`打开收藏：${saved.name}`,hint:`收藏 · ${source(profile)}`,icon:"star",
      searchPriority:1,keywords:`saved query bookmark 收藏 ${saved.name}`,run:()=>actions.openSaved(saved.id,session)});
  }
  for(const history of sourceData.history){
    const profile=profiles.get(history.profileId);
    const session=sessionsByProfile.get(history.profileId);
    items.push({id:`database:history:${history.id}`,label:`打开历史：${history.createdAt}`,hint:`历史 · ${source(profile)} · ${history.outcome}`,icon:"clock",
      searchPriority:-1,keywords:`history 历史 ${history.outcome}${history.hasSql?" sql":""}`,run:()=>actions.openHistory(history.id,session)});
  }
  return items;
}

/**
 * Read bounded catalog pages for one session. We intentionally inspect only a
 * small number of schemas and the first object page of each schema: the palette
 * is a navigation index, not a whole-catalog cache.
 */
export async function loadPaletteCatalog(session:DatabaseSession):Promise<ReadonlyArray<{schema:string|null;objects:CatalogObject[]}>>{
  const target:DatabaseQueryTarget={sessionId:session.id,sessionGeneration:session.generation};
  const schemas=await api.getDatabaseCatalog({target,query:{section:"schemas",schema:null,object:null,search:"",after:null,limit:200},refresh:false});
  if(schemas.status==="permissionRequired")throw new Error("当前账号没有读取数据库对象的权限。");
  const names=[...new Set(schemas.rows.flatMap(row=>row[0]?.text?[row[0].text]:[]))].slice(0,8);
  // A database without schemas can still expose a default namespace.
  const scopes=names.length?names:[null];
  const groups=await Promise.all(scopes.map(async schema=>{
    try{
      const objects=await api.getDatabaseCatalog({target,query:{section:"objects",schema,object:null,search:"",after:null,limit:100},refresh:false});
      if(objects.status==="permissionRequired")return {schema,objects:[] as CatalogObject[]};
      return {schema,objects:objects.rows.flatMap(row=>{const name=row[0]?.text;return name?[{name,kind:row[1]?.text??"table"}]:[]}).slice(0,100)};
    }catch{return {schema,objects:[] as CatalogObject[]};}
  }));
  return groups.filter(group=>group.objects.length);
}

export function paletteObjectPageAllowed(page:DatabaseCatalogPage){return page.status==="complete"||page.status==="truncated";}

export function paletteConnectionAvailable(profile:DatabaseProfile,engineInfos:ReadonlyArray<import("../models/database.ts").DatabaseEngineInfo>){
  return !profile.unavailableReason&&databaseEngineAvailable(profile.config,engineInfos);
}

export interface DatabaseObjectSearchGroup {session:DatabaseSession;schema:string|null;objects:CatalogObject[]}
export interface DatabasePaletteCatalogLookup {
  catalog(request:Parameters<typeof api.getDatabaseCatalog>[0]):Promise<DatabaseCatalogPage>;
}
const defaultLookup:DatabasePaletteCatalogLookup={catalog:api.getDatabaseCatalog};

function terminalCatalogStatus(status:DatabaseCatalogPage["status"]){return status==="permissionRequired"||status==="unavailable";}

/**
 * Bounded remote object search. At most eight connections are scanned, the
 * directory query performs the filtering, and the whole search returns at most
 * 100 matches from the first eight schemas of each connection. A response is
 * released only while `current()` is true, so an old search can never
 * overwrite newer results.
 */
export async function searchPaletteCatalog(
  sessions:ReadonlyArray<DatabaseSession>,
  profiles:ReadonlyArray<DatabaseProfile>,
  engineInfos:ReadonlyArray<import("../models/database.ts").DatabaseEngineInfo>,
  term:string,
  current:()=>boolean,
  signal?:AbortSignal,
  lookup:DatabasePaletteCatalogLookup=defaultLookup,
):Promise<DatabaseObjectSearchGroup[]>{
  if(!current()||signal?.aborted)return [];
  const needle=term.trim().slice(0,256);
  if(!needle)return [];
  const byId=new Map(profiles.map(profile=>[profile.id,profile]));
  const available=sessions
    .filter(session=>{const profile=byId.get(session.profileId);return profile?paletteConnectionAvailable(profile,engineInfos):false;})
    .slice(0,8);
  const groups:DatabaseObjectSearchGroup[]=[];
  let matches=0;
  for(const session of available){
    if(matches>=100||!current()||signal?.aborted)break;
    const target:DatabaseQueryTarget={sessionId:session.id,sessionGeneration:session.generation};
    let schemas:DatabaseCatalogPage;
    try{
      schemas=await lookup.catalog({target,query:{section:"schemas",schema:null,object:null,search:"",after:null,limit:200},refresh:false});
    }catch{continue;}
    if(!current()||signal?.aborted)break;
    if(terminalCatalogStatus(schemas.status))continue;
    const names=[...new Set(schemas.rows.flatMap(row=>row[0]?.text?[row[0].text]:[]))].slice(0,8);
    const scopes=names.length?names:[null];
    for(const schema of scopes){
      if(matches>=100||!current()||signal?.aborted)break;
      try{
        const page=await lookup.catalog({target,query:{section:"objects",schema,object:null,search:needle,after:null,limit:100},refresh:false});
        if(!current()||signal?.aborted)break;
        if(terminalCatalogStatus(page.status))continue;
        const objects=page.rows.flatMap(row=>{const name=row[0]?.text;return name?[{name,kind:row[1]?.text??"table"}]:[]}).slice(0,100);
        if(!objects.length)continue;
        const remaining=100-matches;
        groups.push({session,schema,objects:objects.slice(0,remaining)});
        matches+=Math.min(objects.length,remaining);
      }catch{/* One schema must not hide the rest of the bounded search. */}
    }
  }
  return current()&&!signal?.aborted?groups:[];
}

/** Merge remote and prefetched indexes without duplicate object entries. */
export function mergeDatabaseObjectGroups(
  remote:ReadonlyArray<DatabaseObjectSearchGroup>,
  prefetched:ReadonlyArray<{session:DatabaseSession;schema:string|null;objects:ReadonlyArray<CatalogObject>}>,
  limit=200,
):DatabaseObjectSearchGroup[]{
  const result:DatabaseObjectSearchGroup[]=[];
  const seen=new Set<string>();
  let total=0;
  for(const group of [...remote,...prefetched]){
    const objects:CatalogObject[]=[];
    for(const object of group.objects){
      if(total>=limit)break;
      const key=`${group.session.id}:${group.schema??""}:${object.name}:${object.kind}`;
      if(seen.has(key))continue;
      seen.add(key);objects.push({name:object.name,kind:object.kind});total++;
    }
    if(objects.length)result.push({session:group.session,schema:group.schema,objects});
    if(total>=limit)break;
  }
  return result;
}
