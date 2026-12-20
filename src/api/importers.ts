import {bruToJsonV2,jsonToBruV2} from '@usebruno/lang';
import {parse as parseYaml} from 'yaml';
import {blank,parseCollection,METHODS,type Pair,type Request} from './model.ts';
import {importOpenApi} from './openapi.ts';
import {migrate,readDocument,type WorkspaceDocument} from './workspaceDocument.ts';
export function importBru(text:string):Request {
 let raw:ReturnType<typeof bruToJsonV2>;try{raw=bruToJsonV2(text);}catch{throw new Error('请求文件格式无效，请检查语法。');}
 if(raw.meta?.type!=='http'||!METHODS.includes(raw.http?.method?.toUpperCase()))throw new Error('该请求协议尚未接入。');
 if(raw.auth||raw.http?.auth&&raw.http.auth!=='none')throw new Error('该文件含认证配置，请先移除认证并在内存中配置，防止凭据落盘。');
 if(Object.keys(raw).some(key=>!['meta','http','headers','params','body','script','tests','docs'].includes(key))||raw.params?.some((p:{type:string})=>p.type!=='query'))throw new Error('该集合文件包含尚未兼容的变量、断言、设置或示例；未导入，原文件保持不变。');
 const bodyType=raw.http.body??'none';if(!['none','json','text','xml','form-urlencoded'].includes(bodyType))throw new Error('该请求体类型尚未接入。');
 const rows=(items:Record<string,unknown>[]=[]):Pair[]=>items.map(p=>({key:String(p.name??''),value:String(p.value??''),enabled:p.enabled!==false}));
 const request={...blank(),name:String(raw.meta.name??'Imported'),method:raw.http.method.toUpperCase(),url:String(raw.http.url??''),headers:rows(raw.headers),params:rows(raw.params?.filter((p:{type:string})=>p.type==='query')),bodyType:bodyType==='xml'?'text':bodyType==='form-urlencoded'?'form':bodyType,body:bodyType==='form-urlencoded'?new URLSearchParams(rows(raw.body?.formUrlEncoded).filter(p=>p.enabled).map(p=>[p.key,p.value])).toString():String(raw.body?.[bodyType]??''),preScript:String(raw.script?.req??''),postScript:String(raw.script?.res??''),tests:String(raw.tests??''),docs:String(raw.docs??'')};
 return parseCollection(JSON.stringify({version:1,requests:[request]}))[0];
}
export function exportBru(r:Request,sequence=1){if(['multipart','binary'].includes(r.bodyType))throw new Error('附件请求体仅保留在内存中，请使用 Duo SSH 工作区保存请求结构。');return jsonToBruV2({meta:{name:r.name,type:'http',seq:sequence},http:{method:r.method.toLowerCase(),url:r.url,body:r.bodyType==='form'?'form-urlencoded':r.bodyType,auth:'none'},headers:r.headers.map(p=>({name:p.key,value:p.value,enabled:p.enabled})),params:r.params.map(p=>({name:p.key,value:p.value,enabled:p.enabled,type:'query'})),body:r.bodyType==='form'?{formUrlEncoded:[...new URLSearchParams(r.body)].map(([name,value])=>({name,value,enabled:true}))}:{[r.bodyType]:r.body},script:{req:r.preScript,res:r.postScript},tests:[r.tests,...(r.expectedStatus?[`test("Expected status",()=>expect(res.status).to.equal(${JSON.stringify(Number(r.expectedStatus))}));`]:[]),...(r.contains?[`test("Expected text",()=>expect(typeof res.body==='string'?res.body:JSON.stringify(res.body)).to.include(${JSON.stringify(r.contains)}));`]:[])].filter(Boolean).join("\n"),docs:r.docs});}
export function importFile(text:string,name:string):WorkspaceDocument {
 if(text.length>5*1024*1024)throw new Error('文件超过 5 MiB。');
 if(name.endsWith('.bru'))return migrate([importBru(text)]);
 const data=parseYaml(text);
 if(data?.openapi||data?.swagger)return importOpenApi(data);
 if(data?.version===1||data?.version===2||data?.version===3)return readDocument(JSON.stringify(data));
 throw new Error('支持 Duo SSH JSON、HTTP .bru、OpenAPI 3 / Swagger 2 文档。此格式尚未兼容。');
}
