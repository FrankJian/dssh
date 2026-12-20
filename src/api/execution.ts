import { prepare, assertions, substitute, type Request, type Response, type Pair } from './model';
import {runScript,type WireRequest} from './scripts';
import type { Scope } from './workspaceDocument';
import type {TransportOptions} from './transport';
import {invokeCommand} from '../services/tauri';
export const pairObject=(rows:Pair[])=>Object.fromEntries(rows.filter(p=>p.enabled&&p.key).map(p=>[p.key,p.value]));
export async function execute(request:Request,scopes:Scope[],environment:Pair[],runtime:Record<string,unknown>,authorization:string,isCancelled:()=>boolean, requestId:string, options?:TransportOptions) {
 let variables={...Object.assign({},...scopes.map(s=>pairObject(s.variables))),...runtime};let env=pairObject(environment) as Record<string,unknown>;
 const rows=()=>Object.entries({...env,...variables}).map(([key,value])=>({key,value:typeof value==='string'?value:JSON.stringify(value),enabled:true}));
 const mergedHeaders=new Map<string,Pair>();for(const p of [...scopes.flatMap(s=>s.headers),...request.headers])if(p.enabled)mergedHeaders.set(p.key.toLowerCase(),p);
 // Scripts may resolve or replace the URL before final interpolation.
 let wire:WireRequest={method:request.method,url:request.url,headers:[...mergedHeaders.values()].filter(p=>p.key).map(p=>[p.key,p.value]),body:request.bodyType==='none'?'':request.body};
 let subRequest=0;
 const hooks={cancelled:isCancelled,abort:()=>{void invokeCommand('api_cancel_request',{requestId}).catch(()=>undefined);},sendRequest:async(input:Record<string,unknown>)=>{
  if(isCancelled())throw new Error('已取消');
  if(typeof input.url!=='string')throw new Error('脚本请求必须包含 URL。');
  const method=String(input.method??'GET').toUpperCase();
  const headers=Array.isArray(input.headers)?input.headers:Object.entries((input.headers??{}) as Record<string,string>);
  const scriptRequest={...request,method,url:input.url,params:[],headers:headers.map(([key,value])=>({key:String(key),value:typeof value==='string'?value:JSON.stringify(value),enabled:true})),body:typeof input.data==='string'?input.data:input.data===undefined?'':JSON.stringify(input.data),bodyType:typeof input.data==='object'?'json':input.data===undefined?'none':'text'};
  const payload=prepare(scriptRequest,rows());
  return invokeCommand<Response>('api_send_request',{requestId:`${requestId}:${++subRequest}`,request:{...payload,options:options?{...options,multipart:[],bodyBase64:undefined}:undefined}});
 }};
 let logs:string[]=[];let checks= [] as ReturnType<typeof assertions>;
 for(const code of [...scopes.map(s=>s.preScript),request.preScript])if(code.trim()){
  if(isCancelled())throw new Error('已取消');const r=await runScript(code,wire,variables,env,undefined,hooks);wire=r.request;variables=r.variables;env=r.environment;logs.push(...r.logs);checks.push(...r.checks);if(r.skipped)return {skipped:true as const,variables,environment:env,logs,checks};
 }
 const payload=prepare({...request,method:wire.method,url:wire.url,body:wire.body,headers:wire.headers.map(([key,value])=>({key,value,enabled:true}))},rows(),authorization);
 if(isCancelled())throw new Error('已取消');
 if(request.bodyType==='binary'&&options?.bodyBase64===undefined)throw new Error('请先选择二进制请求体文件。');
 if(request.bodyType==='multipart'&&!options?.multipart.length)throw new Error('请先添加 multipart 表单字段。');
 const parts=request.bodyType==='multipart'?options?.multipart.map(p=>({...p,name:substitute(p.name,rows()),value:substitute(p.value,rows())})):[];
 const transport=options?{...options,multipart:parts,bodyBase64:request.bodyType==='binary'?options.bodyBase64:undefined}:undefined;
 const response=await invokeCommand<Response>('api_send_request',{request:{...payload,options:transport},requestId});
 if(isCancelled())throw new Error('已取消');
 for(const code of [request.postScript,...[...scopes].reverse().map(s=>s.postScript),request.tests,...[...scopes].reverse().map(s=>s.tests)])if(code.trim()){
  try{const r=await runScript(code,payload,variables,env,response,hooks);variables=r.variables;env=r.environment;logs.push(...r.logs);checks.push(...r.checks);}catch(error){checks.push({name:error instanceof Error?error.message:"Post script failed",passed:false});}
 }
 checks.push(...assertions(request,response));
 return {skipped:false as const,response,variables,environment:env,logs,checks};
}
export function preview(request:Request,scopes:Scope[],environment:Pair[],runtime:Record<string,unknown>,authorization:string){
 if(['multipart','binary'].includes(request.bodyType))throw new Error('附件请求暂不能生成等价代码，请使用文本请求体。');
 const values={...pairObject(environment),...Object.assign({},...scopes.map(s=>pairObject(s.variables))),...runtime};
 const rows=Object.entries(values).map(([key,value])=>({key,value:typeof value==='string'?value:JSON.stringify(value),enabled:true}));
 return prepare({...request,headers:[...scopes.flatMap(s=>s.headers),...request.headers]},rows,substitute(authorization,rows));
}
