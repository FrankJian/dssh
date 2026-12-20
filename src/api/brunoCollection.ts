import {collectionBruToJson,jsonToCollectionBru,bruToEnvJsonV2,envJsonToBruV2} from '@usebruno/lang';
import {importBru,exportBru} from './importers.ts';
import {scope,type Scope,type WorkspaceDocument} from './workspaceDocument.ts';
import type {Pair} from './model.ts';
export type CollectionFile={path:string;text:string};
function parseScope(text:string){try{return collectionBruToJson(text);}catch{throw new Error('集合公共配置格式无效，请检查语法。');}}
function parseEnvironment(text:string){try{return bruToEnvJsonV2(text);}catch{throw new Error('环境配置格式无效，请检查语法。');}}
const rows=(values:Pair[])=>values.map(p=>({name:p.key,value:p.value,enabled:p.enabled}));
function readScope(text:string,name:string):Scope {
 const raw=parseScope(text);
 if(raw.auth&&Object.keys(raw.auth).some(k=>k!=='mode')||raw.auth?.mode&&!['none','inherit'].includes(raw.auth.mode))throw new Error('Collection/Folder 含认证配置，请先在认证面板设置。');
 if(raw.query?.length||raw.vars?.res?.length)throw new Error('此集合含尚未兼容的公共 query 或响应变量表达式，未导入。');
 const pair=(p:any):Pair=>({key:String(p.name),value:String(p.value??''),enabled:p.enabled!==false});
 return {...scope(name),headers:(raw.headers??[]).map(pair),variables:(raw.vars?.req??[]).map(pair),preScript:String(raw.script?.req??''),postScript:String(raw.script?.res??''),tests:String(raw.tests??''),docs:String(raw.docs??'')};
}
function writeScope(value:Scope,type:string){return jsonToCollectionBru({meta:{name:value.name,type},headers:rows(value.headers),vars:{req:rows(value.variables)},script:{req:value.preScript,res:value.postScript},tests:value.tests,docs:value.docs});}
function safePath(value:string):string {
 const parts=value.split('/');
 if(parts.some(p=>!p||p==='.'||p==='..'||/[\\:*?"<>|]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))throw new Error('文件夹名称含不支持的路径字符，请先重命名。');
 return parts.join('/');
}
export function importBrunoFolder(files:CollectionFile[]):WorkspaceDocument {
 const map=new Map(files.map(file=>[file.path,file.text]));
 const config=map.get('bruno.json');if(!config)throw new Error('集合目录缺少配置文件，请选择有效的集合根目录。');
 let info:{name?:unknown};try{info=JSON.parse(config);}catch{throw new Error('集合目录配置格式无效。');}const name=String(info.name??'API 集合');
 const collection=map.has('collection.bru')?readScope(map.get('collection.bru')!,name):scope(name);
 const folders:Scope[]=[];const folderNames=new Map<string,string>();
 for(const file of files.filter(f=>f.path.endsWith('/folder.bru'))){const path=file.path.slice(0,-'/folder.bru'.length);safePath(path);const raw=parseScope(file.text);const folderName=String(raw.meta?.name??path);safePath(folderName);folderNames.set(path,folderName);folders.push(readScope(file.text,folderName));}
 const requests=[];
 for(const file of files.filter(f=>f.path.endsWith('.bru')&&f.path!=='collection.bru'&&!f.path.endsWith('/folder.bru')&&!f.path.startsWith('environments/'))){
  safePath(file.path);const r=importBru(file.text);r.collection=name;const path=file.path.split('/').slice(0,-1).join('/');r.folder=folderNames.get(path)??path;
  if(r.folder&&!folders.some(f=>f.name===r.folder))folders.push(scope(r.folder));requests.push(r);
 }
 if(!requests.length)throw new Error('Collection 中没有可导入的 HTTP 请求。');
 if(requests.length>500)throw new Error('Collection 超过 500 个请求。');
 const environments=files.filter(f=>f.path.startsWith('environments/')&&f.path.endsWith('.bru')).map(file=>{const raw=parseEnvironment(file.text);return {id:crypto.randomUUID(),name:file.path.slice('environments/'.length,-4),values:(raw.variables??[]).map((p:any)=>({key:String(p.name),value:String(p.value??''),enabled:p.enabled!==false}))};});
 return {version:2,requests,collections:[{...collection,folders}],environments};
}
export function exportBrunoFolder(doc:WorkspaceDocument,name:string):CollectionFile[] {
 const c=doc.collections.find(c=>c.name===name);if(!c)throw new Error('Collection 不存在。');
 const files:CollectionFile[]=[{path:'bruno.json',text:JSON.stringify({version:'1',name:c.name,type:'collection',ignore:['node_modules','.git']},null,2)},{path:'collection.bru',text:writeScope(c,'collection')}];
 for(const f of c.folders)files.push({path:`${safePath(f.name)}/folder.bru`,text:writeScope(f,'folder')});
 doc.requests.filter(r=>r.collection===name).forEach((r,i)=>{const basename=(r.name||'request').replace(/[\\/:*?"<>|]/g,'_').replace(/[. ]+$/,'')||'request';files.push({path:`${r.folder?safePath(r.folder)+'/':''}${String(i+1).padStart(3,'0')}-${basename}.bru`,text:exportBru(r,i+1)});});
 // Environment values retain their existing memory-only policy on export.
 for(const e of doc.environments)files.push({path:`environments/${safePath(e.name)}.bru`,text:envJsonToBruV2({variables:rows(e.values.map(p=>({...p,value:''})))})});
 if(new Set(files.map(f=>f.path.toLowerCase())).size!==files.length)throw new Error('文件名在不区分大小写的磁盘上冲突，请先重命名。');
 return files;
}
