import { getQuickJS } from 'quickjs-emscripten';
import type { Response } from './model';
export type WireRequest = { method: string; url: string; headers: [string,string][]; body: string };
export type ScriptResult = { request: WireRequest; variables: Record<string,unknown>; environment: Record<string,unknown>; checks: {name:string;passed:boolean;error?:string}[]; logs: string[]; skipped: boolean };
// QuickJS receives only JSON values: no browser, Tauri, file, or network handles.
export async function runScript(code: string, request: WireRequest, variables: Record<string,unknown>, environment: Record<string,unknown>, response?: Response, hooks: {sendRequest?:(request:Record<string,unknown>)=>Promise<Response>;cancelled?:()=>boolean;abort?:()=>void} = {}): Promise<ScriptResult> {
 const engine=await getQuickJS();
 const runtime=engine.newRuntime();runtime.setMemoryLimit(16*1024*1024);runtime.setMaxStackSize(512*1024);
 let sliceStarted=Date.now();const deadline=Date.now()+30000;runtime.setInterruptHandler(()=>Date.now()-sliceStarted>2000);
 const vm=runtime.newContext();let disposed=false;
 const deferreds=new Set<ReturnType<typeof vm.newPromise>>();
 const http=vm.newFunction('__hostHttp',json=>{
  const deferred=vm.newPromise();deferreds.add(deferred);
  const requestJson=vm.getString(json);
  const work=Promise.resolve().then(()=>{if(!hooks.sendRequest)throw new Error('HTTP bridge is unavailable');if(hooks.cancelled?.())throw new Error('Script cancelled');return hooks.sendRequest(JSON.parse(requestJson));});
  work.then(response=>{if(disposed)return;const value=vm.newString(JSON.stringify(response));deferred.resolve(value);value.dispose();},()=>{if(disposed)return;const value=vm.newString('Script HTTP request failed');deferred.reject(value);value.dispose();});
  return deferred.handle;
 });vm.setProp(vm.global,'__hostHttp',http);http.dispose();
 const source = `const state=${JSON.stringify({request,variables,environment,response,checks:[],logs:[],skipped:false})};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const duo={getVar:k=>state.variables[k],setVar:(k,v)=>{state.variables[k]=v},deleteVar:k=>delete state.variables[k],getEnvVar:k=>state.environment[k],setEnvVar:(k,v)=>{state.environment[k]=v},deleteEnvVar:k=>delete state.environment[k],hasVar:k=>own(state.variables,k),hasEnvVar:k=>own(state.environment,k),runner:{skipRequest:()=>{state.skipped=true}},sendRequest:async input=>{const output=JSON.parse(await __hostHttp(JSON.stringify(input)));try{output.body=JSON.parse(output.body)}catch{}return output;}};
const bru=duo;
const console={log:(...args)=>state.logs.push(args.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ')),warn:(...args)=>console.log(...args),error:(...args)=>console.log(...args)};
const req={getUrl:()=>state.request.url,setUrl:v=>state.request.url=String(v),getMethod:()=>state.request.method,setMethod:v=>state.request.method=String(v).toUpperCase(),getBody:()=>{try{return JSON.parse(state.request.body)}catch{return state.request.body}},setBody:v=>state.request.body=typeof v==='string'?v:JSON.stringify(v),getHeaders:()=>Object.fromEntries(state.request.headers),getHeader:k=>state.request.headers.find(h=>h[0].toLowerCase()===k.toLowerCase())?.[1],setHeader:(k,v)=>{req.removeHeader(k);state.request.headers.push([String(k),String(v)])},removeHeader:k=>{state.request.headers=state.request.headers.filter(h=>h[0].toLowerCase()!==k.toLowerCase())}};
const responseBody=()=>{try{return JSON.parse(state.response.body)}catch{return state.response?.body}};
const res={status:state.response?.status,body:state.response?responseBody():undefined,headers:Object.fromEntries(state.response?.headers??[]),responseTime:state.response?.elapsedMs,getStatus:()=>state.response?.status,getBody:responseBody,getHeaders:()=>res.headers,getHeader:k=>state.response?.headers.find(h=>h[0].toLowerCase()===k.toLowerCase())?.[1],getResponseTime:()=>state.response?.elapsedMs};
function expect(value){let negate=false;const check=(ok,message)=>{if(negate?ok:!ok)throw new Error(message);negate=false;return chain};const chain={equal:other=>check(value===other,'Expected equality'),equals:other=>check(value===other,'Expected equality'),eql:other=>check(JSON.stringify(value)===JSON.stringify(other),'Expected deep equality'),include:part=>check(value?.includes?.(part)??false,'Expected inclusion'),above:n=>check(value>n,'Expected greater value'),below:n=>check(value<n,'Expected smaller value'),a:type=>check(typeof value===type,'Unexpected type'),property:key=>check(value!=null&&own(value,key),'Missing property')};for(const name of ['to','be','have','and','deep'])Object.defineProperty(chain,name,{get:()=>chain});Object.defineProperty(chain,'not',{get:()=>{negate=!negate;return chain}});for(const [name,v] of [['true',true],['false',false],['null',null],['undefined',undefined]])Object.defineProperty(chain,name,{get:()=>check(value===v,'Unexpected value')});return chain;}
const pendingTests=[];function test(name,fn){const index=state.checks.length;state.checks.push({name:String(name),passed:false});const task=(async()=>{try{await fn();state.checks[index]={name:String(name),passed:true}}catch(error){state.checks[index]={name:String(name),passed:false,error:String(error.message)}}})();pendingTests.push(task);return task;}
(async function(){'use strict';\n${code}\nawait Promise.all(pendingTests);\nreturn JSON.stringify({request:state.request,variables:state.variables,environment:state.environment,checks:state.checks,logs:state.logs,skipped:state.skipped});})();`;
 try {
  const result=vm.evalCode(source);
  if(result.error){const err=vm.dump(result.error);result.error.dispose();throw new Error(`脚本执行失败：${err?.message??'超时或内存超限'}`);}
  try {
   let settled:Awaited<ReturnType<typeof vm.resolvePromise>>|undefined;
   void vm.resolvePromise(result.value).then(value=>{settled=value;});
   while(!settled){
    if(hooks.cancelled?.())throw new Error('脚本已取消。');
    if(Date.now()>deadline)throw new Error('脚本执行超过 30 秒。');
    sliceStarted=Date.now();const jobs=runtime.executePendingJobs();
    if(jobs.error){const error=vm.dump(jobs.error);jobs.error.dispose();throw new Error(`脚本执行失败：${error?.message??'任务执行失败'}`);}
    if(!settled)await new Promise(resolve=>setTimeout(resolve,5));
   }
   const completed=settled as Awaited<ReturnType<typeof vm.resolvePromise>>;
   if(completed.error){const err=vm.dump(completed.error);completed.error.dispose();throw new Error(`脚本执行失败：${err?.message??String(err)}`);}
   const value=vm.getString(completed.value);completed.value.dispose();return JSON.parse(value);
  } finally {result.value.dispose();}
 } catch(error){hooks.abort?.();throw error;}
 finally {disposed=true;for(const deferred of deferreds)deferred.dispose();vm.dispose();runtime.dispose();}
}
