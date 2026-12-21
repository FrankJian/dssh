import type {Request} from './model.ts';
import type {Collection,Scope,WorkspaceDocument} from './workspaceDocument.ts';
export function structureSignature(doc:WorkspaceDocument){return JSON.stringify(doc.collections.map(c=>({id:c.id,name:c.name,folders:c.folders.map(f=>({id:f.id,name:f.name,ignored:f.ignored}))})));}
const config=(live:Scope,saved:Scope|undefined,commit:boolean):Scope=>({...(!saved||commit?live:saved),id:live.id,name:live.name,ignored:live.ignored});
/** Structural saves remap saved requests, never copy unsaved request bodies or scope edits. */
export function projectSavedWorkspace(saved:WorkspaceDocument,live:WorkspaceDocument,options:{request?:Request;requests?:Request[];all?:boolean;environments?:boolean;scopeId?:string}={}):WorkspaceDocument{
 const commits=[...(options.requests??[]),...(options.request?[options.request]:[])];
 const commitScopes=new Set(options.request?[options.request.collection]:[]);const scopeName=live.collections.find(c=>c.id===options.scopeId)?.name;if(scopeName)commitScopes.add(scopeName);
 const collections:Collection[]=live.collections.map(c=>{const old=saved.collections.find(o=>o.id===c.id);return {...config(c,old,!!options.all||commitScopes.has(c.name)),folders:c.folders.map(f=>config(f,old?.folders.find(o=>o.id===f.id),!!options.all||commitScopes.has(c.name)))};});
 let requests=options.all?[...live.requests]:saved.requests.flatMap(r=>{
  if(!live.requests.some(item=>item.id===r.id))return [];
  const old=saved.collections.find(c=>c.name===r.collection);const current=collections.find(c=>c.id===old?.id);if(!current)return [];
  const folder=r.folder?old?.folders.find(f=>f.name===r.folder):undefined;const currentFolder=folder?current.folders.find(f=>f.id===folder.id):undefined;
  if(r.folder&&!currentFolder)return [];
  return [{...r,collection:current.name,folder:currentFolder?.name??''}];
 });
 for(const request of commits){if(!live.requests.some(r=>r.id===request.id))continue;
  const item=structuredClone(request);if(requests.some(r=>r.id===item.id))requests=requests.map(r=>r.id===item.id?item:r);else requests.push(item);
 }
 return {version:3,collections,requests,environments:options.all||options.environments?live.environments:saved.environments,activeEnvironment:live.activeEnvironment};
}
