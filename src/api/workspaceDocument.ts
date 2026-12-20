import { blank, parseCollection, type Request, type Pair } from './model.ts';
export type Scope = { id:string; name:string; headers:Pair[]; variables:Pair[]; preScript:string; postScript:string; tests:string; docs:string; ignored?:boolean };
export type Collection = Scope & { folders:Scope[] };
export type Environment = {id:string;name:string;values:Pair[];persistValues?:boolean};
export type WorkspaceDocument = {version:2|3;requests:Request[];collections:Collection[];environments:Environment[];activeEnvironment?:string};
export const scope=(name:string):Scope=>({id:crypto.randomUUID(),name,headers:[],variables:[],preScript:'',postScript:'',tests:'',docs:''});
export function migrate(requests:Request[]):WorkspaceDocument {
 if(!requests.length)requests=[blank()];
 const collections=[...new Set(requests.map(r=>r.collection))].map(name=>({...scope(name),folders:[...new Set(requests.filter(r=>r.collection===name&&r.folder).map(r=>r.folder))].map(scope)}));
 return {version:2,requests,collections,environments:[{id:crypto.randomUUID(),name:'Local',values:[]}]};
}
function validRows(value:unknown):value is Pair[]{return Array.isArray(value)&&value.length<=200&&value.every(p=>p&&typeof p.key==='string'&&typeof p.value==='string'&&typeof p.enabled==='boolean'&&(p.description===undefined||typeof p.description==='string')&&(p.secret===undefined||typeof p.secret==='boolean'));}
function readScope(raw:Scope):Scope {
 if(!raw||typeof raw.name!=='string'||!validRows(raw.headers)||!validRows(raw.variables)||['preScript','postScript','tests','docs'].some(k=>typeof raw[k as keyof Scope]!=='string'))throw new Error('集合公共配置无效。');
 return {...scope(raw.name),headers:raw.headers,variables:raw.variables,preScript:raw.preScript,postScript:raw.postScript,tests:raw.tests,docs:raw.docs,ignored:raw.ignored===true};
}
export function readDocument(text:string):WorkspaceDocument {
 if(text.length>5*1024*1024)throw new Error('文件超过 5 MiB。');
 const raw=JSON.parse(text);
 if(raw.version===1)return migrate(parseCollection(text));
 if(![2,3].includes(raw.version)||!Array.isArray(raw.collections)||raw.collections.length>100||!Array.isArray(raw.environments)||raw.environments.length>100)throw new Error('工作区格式无效。');
 const requests=parseCollection(JSON.stringify({version:1,requests:raw.requests}));
 const collections=raw.collections.map((c:Collection)=>{if(!Array.isArray(c.folders)||c.folders.length>500)throw new Error('文件夹配置无效。');return {...readScope(c),folders:c.folders.map(f=>{if(!f.name||f.name.split('/').length>32||f.name.split('/').some(p=>!p||p==='.'||p==='..'||/[\\\u0000-\u001f]/.test(p)))throw new Error('文件夹路径无效。');return readScope(f);})};});
 if(new Set(collections.map((c:Collection)=>c.name)).size!==collections.length)throw new Error("Duplicate Collection names");
 for(const r of requests)if(!collections.some((c:Collection)=>c.name===r.collection&&(!r.folder||c.folders.some(f=>f.name===r.folder))))throw new Error('请求引用的集合不存在。');
 const environments=raw.environments.map((e:Environment)=>{if(typeof e.name!=='string'||!validRows(e.values))throw new Error('环境配置无效。');return {id:crypto.randomUUID(),name:e.name,values:e.values.map(v=>({...v,description:typeof v.description==='string'?v.description:'',secret:v.secret===true})),persistValues:raw.version===3&&e.persistValues===true};});
 if(!requests.length&&raw.version<3){const request=blank();if(collections[0])request.collection=collections[0].name;else collections.push({...scope(request.collection),folders:[]});requests.push(request);}
 return {version:raw.version,requests,collections,environments,activeEnvironment:typeof raw.activeEnvironment==='string'?raw.activeEnvironment:undefined};
}
export const WORKSPACE_KEY='dssh.api.workspace.v2';
export function loadDocument():WorkspaceDocument {
 const current=localStorage.getItem(WORKSPACE_KEY);if(current)return readDocument(current);
 const old=localStorage.getItem('dssh.api.collections.v1');return old?migrate(parseCollection(old)):{version:3,requests:[],collections:[],environments:[{id:crypto.randomUUID(),name:'Local',values:[]}]};
}

/** v3 migration: old environment values stay transient until explicitly applied. */
export function serializeDocument(document:WorkspaceDocument):string {
 return JSON.stringify({...document,version:3,environments:document.environments.map(e=>({...e,values:e.values.map(v=>({...v,value:e.persistValues&&!v.secret?v.value:''}))}))},null,2);
}
