import {useEffect,useRef,useState} from 'react';
import type {Request} from './model';
import {serializeDocument,WORKSPACE_KEY,type Environment,type WorkspaceDocument} from './workspaceDocument';
import {projectSavedWorkspace,structureSignature} from './workspacePersistence';
import {saveApiCollectionFile,type DiskDocument} from '../services/apiStorage';
export function useWorkspacePersistence(initial:WorkspaceDocument,live:WorkspaceDocument,onFile:(file:DiskDocument)=>void){
 const [saved,setSaved]=useState(initial);const [pending,setPending]=useState(false);const [error,setError]=useState('');
 const committed=useRef(initial),latest=useRef(live),binding=useRef<DiskDocument|null>(null),generation=useRef(0),queue=useRef<Promise<unknown>>(Promise.resolve());
 const fileCallback=useRef(onFile);latest.current=live;fileCallback.current=onFile;
 function reset(doc:WorkspaceDocument,file:DiskDocument|null){generation.current++;committed.current=doc;binding.current=file;setSaved(doc);setError('');}
 function commit(options:{request?:Request;requests?:Request[];environments?:Environment[];scopeId?:string;activeEnvironment?:string}={}){
  const epoch=generation.current;
  const task=queue.current.then(async()=>{
   if(epoch!==generation.current)return;
   const snapshot={...latest.current,...(options.environments?{environments:options.environments}:{}),...(options.activeEnvironment!==undefined?{activeEnvironment:options.activeEnvironment}:{})};
   const next=projectSavedWorkspace(committed.current,snapshot,{request:options.request,requests:options.requests,environments:!!options.environments,scopeId:options.scopeId});
   if(JSON.stringify(next)===JSON.stringify(committed.current)&&!options.request&&!options.requests?.length)return true;
   setPending(true);
   try{
    const text=serializeDocument(next);const file=binding.current;
    if(file){const written=await saveApiCollectionFile(text,file);if(!written)throw new Error('保存未完成。');if(epoch!==generation.current)return;binding.current=written;fileCallback.current(written);}
    else localStorage.setItem(WORKSPACE_KEY,text);
    if(epoch===generation.current){committed.current=next;setSaved(next);setError('');return true;}
   }catch(cause){if(epoch===generation.current){setError(cause instanceof Error?cause.message:'保存失败，请重试。');return false;}}
   finally{setPending(false);}
  });queue.current=task.catch(()=>undefined);return task;
 }
 const metadata=structureSignature(live);const ids=live.requests.map(r=>r.id).join(',');
 useEffect(()=>{if(structureSignature(committed.current)!==metadata||committed.current.requests.some(r=>!latest.current.requests.some(item=>item.id===r.id)))void commit();},[metadata,ids]);
 const projected=projectSavedWorkspace(saved,live);
 const requestDirty=(request:Request)=>JSON.stringify(projected.requests.find(r=>r.id===request.id))!==JSON.stringify(request);
 const dirty=!!error||structureSignature(live)!==structureSignature(saved)||saved.requests.some(r=>!live.requests.some(item=>item.id===r.id))||live.requests.some(requestDirty)||JSON.stringify(live.collections)!==JSON.stringify(projected.collections);
 async function flush(){let task:Promise<unknown>;do{task=queue.current;await task;}while(task!==queue.current);}
 return {saved,dirty,pending,error,requestDirty,reset,isSaved:(id:string)=>committed.current.requests.some(request=>request.id===id),saveRequest:(request:Request)=>commit({request:structuredClone(request)}),saveRequests:(requests:Request[])=>commit({requests:structuredClone(requests)}),saveEnvironments:(environments:Environment[])=>commit({environments:structuredClone(environments)}),saveActiveEnvironment:(activeEnvironment:string)=>commit({activeEnvironment}),saveScope:(scopeId:string)=>commit({scopeId}),flush};
}
