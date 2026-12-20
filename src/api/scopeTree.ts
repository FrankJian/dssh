import type {Request} from './model.ts';
import {scope, type Scope, type Collection} from './workspaceDocument.ts';
export const inside=(path:string,parent:string)=>!parent||path===parent||path.startsWith(parent+'/');
export function nodeName(value:string){if(typeof value!=='string')throw new Error('请输入有效名称。');const name=value.trim();if(!name||name.length>120||/[/\\\u0000-\u001f]/.test(name)||name==='.'||name==='..')throw new Error('名称须为 1～120 个字符，不能包含斜杠或控制字符。');return name;}
export function folderPaths(c:Collection){const paths=new Set<string>();for(const folder of c.folders) {let path='';for(const part of folder.name.split('/').filter(Boolean)){path=path?path+'/'+part:part;paths.add(path);}}return [...paths];}
export function renameNode(collections:Collection[],requests:Request[],id:string,path:string,name:string){
 const c=collections.find(c=>c.id===id);if(!c)throw new Error('集合已不存在。');name=nodeName(name);
 const parent=path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';const target=parent?parent+'/'+name:name;
 if(path?folderPaths(c).some(p=>p===target&&p!==path):collections.some(other=>other.id!==id&&other.name===name))throw new Error('同级名称已存在。');
 const remap=(p:string)=>inside(p,path)?target+p.slice(path.length):p;
 return {collections:collections.map(item=>item.id!==id?item:path?{...item,folders:item.folders.map(f=>({...f,name:remap(f.name)}))}:{...item,name}),requests:requests.map(r=>r.collection!==c.name?r:path?{...r,folder:remap(r.folder)}:{...r,collection:name})};
}
export function cloneNode(collections:Collection[],requests:Request[],id:string,path:string){
 const c=collections.find(c=>c.id===id);if(!c)throw new Error('集合已不存在。');
 const base=(path||c.name)+' 副本';let target=base;let n=2;const names=path?folderPaths(c):collections.map(c=>c.name);while(names.includes(target))target=base+' '+n++;
 const remap=(p:string)=>target+p.slice(path.length);
 const copied=requests.filter(r=>r.collection===c.name&&inside(r.folder,path)).map(r=>({...structuredClone(r),id:crypto.randomUUID(),collection:path?c.name:target,folder:path?remap(r.folder):r.folder}));
 if(path){const folders:Scope[]=c.folders.filter(f=>inside(f.name,path)).map(f=>({...structuredClone(f),id:crypto.randomUUID(),name:remap(f.name)}));if(!folders.some(f=>f.name===target))folders.unshift(scope(target));return {collections:collections.map(item=>item.id===id?{...item,folders:[...item.folders,...folders]}:item),requests:[...requests,...copied]};}
 return {collections:[...collections,{...structuredClone(c),id:crypto.randomUUID(),name:target,folders:c.folders.map(f=>({...structuredClone(f),id:crypto.randomUUID()}))}],requests:[...requests,...copied]};
}
