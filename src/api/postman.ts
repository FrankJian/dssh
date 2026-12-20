import type {Pair} from './model.ts';
import {scope,type WorkspaceDocument} from './workspaceDocument.ts';
type Data=Record<string,any>;
const rows=(values:Pair[])=>values.map(p=>({key:p.key,value:p.value,disabled:!p.enabled,type:'string'}));
const events=(s:{preScript:string;postScript:string;tests:string})=>[
 ...(s.preScript?[{listen:'prerequest',script:{type:'text/javascript',exec:s.preScript.split('\n')}}]:[]),
 ...(s.postScript||s.tests?[{listen:'test',script:{type:'text/javascript',exec:[s.postScript,s.tests].join('\n').split('\n')}}]:[])
];
export function exportPostman(doc:WorkspaceDocument, collectionName:string):string {
 const c=doc.collections.find(c=>c.name===collectionName);if(!c)throw new Error('Collection 不存在。');
 if(c.headers.length||c.folders.some(f=>f.headers.length))throw new Error('Postman 不支持独立的公共请求头。请改用 Duo SSH 格式以保留公共配置。');
 const item:Data[]=[];const nodes=new Map<string,Data>();
 const getFolder=(path:string):Data[]=>{if(!path)return item;if(nodes.has(path))return nodes.get(path)!.item;const parent=path.split('/').slice(0,-1).join('/');const config=c.folders.find(f=>f.name===path)??scope(path);const node={name:path.split('/').pop(),description:config.docs,variable:rows(config.variables),event:events(config),item:[]};getFolder(parent).push(node);nodes.set(path,node);return node.item;};
 for(const f of c.folders)getFolder(f.name);
 for(const r of doc.requests.filter(r=>r.collection===c.name)){
  // The documented Bruno subset is adapted explicitly; arbitrary unsupported APIs are not rewritten.
  const preamble=`const bru = {getVar:k=>pm.variables.get(k),setVar:(k,v)=>pm.variables.set(k,v),getEnvVar:k=>pm.environment.get(k),setEnvVar:(k,v)=>pm.environment.set(k,v)};\nconst req={getUrl:()=>pm.request.url.toString(),setUrl:v=>pm.request.url.update(v),getMethod:()=>pm.request.method,setMethod:v=>pm.request.method=v,getHeader:k=>pm.request.headers.get(k),setHeader:(k,v)=>pm.request.headers.upsert({key:k,value:v}),getBody:()=>pm.request.body.raw,setBody:v=>pm.request.body.update({mode:'raw',raw:typeof v==='string'?v:JSON.stringify(v)})};\nconst test=pm.test,expect=pm.expect;\nconst res=typeof pm.response==='undefined'?{}:{status:pm.response.code,body:(()=>{try{return pm.response.json()}catch{return pm.response.text()}})(),getBody:()=>pm.response.json(),getHeader:k=>pm.response.headers.get(k)};\n`;
  const event=events(r).map(e=>({...e,script:{...e.script,exec:[preamble,...e.script.exec]}}));
  const body=r.bodyType==='none'?undefined:r.bodyType==='form'?{mode:'urlencoded',urlencoded:[...new URLSearchParams(r.body)].map(([key,value])=>({key,value}))}:{mode:'raw',raw:r.body,options:{raw:{language:r.bodyType==='json'?'json':'text'}}};
  const url=r.params.filter(p=>p.enabled&&p.key).reduce((url,p)=>`${url}${url.includes('?')?'&':'?'}${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`,r.url);
  getFolder(r.folder).push({name:r.name,event,request:{method:r.method,url,header:rows(r.headers),description:r.docs,...(body?{body}:{}),auth:{type:'noauth'}}});
 }
 return JSON.stringify({info:{name:c.name,description:c.docs,schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},variable:rows(c.variables),event:events(c),item},null,2);
}
