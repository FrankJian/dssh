import {copyToolText} from '../services/toolsService';
import {useWorkspacePersistence} from './useWorkspacePersistence';
import {RequestTabs,loadRequestTabs,storeRequestTabs} from './RequestTabs';
import {WorkspaceOverview} from './WorkspaceOverview';
import {RequestCodeDialog} from './RequestCodeDialog';
import {CollectionTree,type TreeTarget,type TreeAction} from './CollectionTree';
import {inside,cloneNode,renameNode,nodeName,folderPaths} from './scopeTree';
import {EnvironmentManager} from './EnvironmentManager';
import {serializeDocument} from './workspaceDocument';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {ApiTabs} from './ApiTabs';
import {useApiLayout} from './useApiLayout';
import {CodeInput} from './CodeInput';
import {JsonBody} from './JsonBody';
import {ResponseTools} from './ResponseTools';
import {ResponseResultDialog} from './ResponseResultDialog';
import {IconButton} from '../ui/IconButton';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { SelectMenu } from '../ui/SelectMenu';
import {parseRunData,runReport,type RunRow} from './runner';
import {TransportEditor,UploadEditor} from './TransportEditor';
import {BinaryResponse} from './BinaryResponse';
import {defaultTransport,type TransportOptions} from './transport';
import {Rows} from './KeyValueRows';
import { useConfirmation } from '../ui/useConfirmation';
import { METHODS, blank, assertions, type Request, type Response, type Pair } from './model';
import {invokeCommand} from '../services/tauri';
import {Dialog} from '../ui/Dialog';
import {ScopeEditor, CodeActions} from './ScopeEditor';
import {loadDocument, scope, type Collection, type Environment, type Scope} from './workspaceDocument';
import {execute, preview} from './execution';
import {CODE_TARGETS, generateCode, queryJson} from './codegen';
import {apiCollectionFileVersion,openApiCollectionFile,reloadApiCollectionFile,type DiskDocument} from '../services/apiStorage';
import {exportOpenApi} from './openapi';
import {importFile} from './importers';
import './api.css';

export default function ApiWorkspace({sidebarVisible=true,active=true}:{sidebarVisible?:boolean;active?:boolean}) {
  const layout=useApiLayout();
  const urlInput=useRef<HTMLInputElement>(null);
  const searchInput=useRef<HTMLInputElement>(null);
  const [treeTarget,setTreeTarget]=useState<TreeTarget|null>(null);
  const [codeDialog,setCodeDialog]=useState(false);
  const [artifactDialog,setArtifactDialog]=useState(false);
  const [resultDialog,setResultDialog]=useState(false);
  const [info,setInfo]=useState<TreeTarget|null>(null);
  const [nameDialog,setNameDialog]=useState<{action:TreeAction;target:TreeTarget}|null>(null);
  const [nodeDraft,setNodeDraft]=useState('');
  const [nodeError,setNodeError]=useState('');
  const [initial] = useState(()=>{try{return {document:loadDocument(),error:''};}catch(e){return {document:{version:2 as const,requests:[blank()],collections:[{...scope('我的集合'),folders:[]}],environments:[],activeEnvironment:undefined as string|undefined},error:e instanceof Error?e.message:'读取失败'};}});
  const [initialTabs]=useState(()=>loadRequestTabs(initial.document.requests));
  const [surface,setSurface]=useState(initialTabs.ids.length?'requests':'overview');
  const [requests,setRequests] = useState<Request[]>(initial.document.requests);
  const [collections,setCollections]=useState<Collection[]>(initial.document.collections);
  const [environments,setEnvironments]=useState<Environment[]>(initial.document.environments);
  const [environmentId,setEnvironmentId]=useState(initial.document.activeEnvironment===undefined?initial.document.environments[0]?.id??'':initial.document.environments.find(e=>e.name===initial.document.activeEnvironment)?.id??'');
  const [scopeDialog,setScopeDialog]=useState<{collection:string;folder?:string}|null>(null);
  const [disk,setDisk]=useState<DiskDocument|null>(null);
  const [diskChanged,setDiskChanged]=useState(false);
  const [fileBusy,setFileBusy]=useState(false);
  const [network,setNetwork]=useState<Record<string,TransportOptions>>({});
  const [attachments,setAttachments]=useState<Record<string,Pick<TransportOptions,'bodyBase64'|'multipart'>>>({});
  const [runtime,setRuntime]=useState<Record<string,unknown>>({});
  const [consoleLogs,setConsoleLogs]=useState<string[]>([]);
  const [runner,setRunner]=useState<RunRow[]>([]);
  const [runData,setRunData]=useState('[]');
  const [runDataName,setRunDataName]=useState('data.json');
  const [iterations,setIterations]=useState(1);
  const [reportFormat,setReportFormat]=useState('json');
  const [codeTarget,setCodeTarget]=useState('curl');
  const [generated,setGenerated]=useState('');
  const [generatedName,setGeneratedName]=useState('request.txt');
  const [responseMode,setResponseMode]=useState('pretty');
  const [jsonPath,setJsonPath]=useState('');
  const [jsonFold,setJsonFold]=useState({mode:'expand' as 'expand'|'collapse',version:0});
  const [openTabIds,setOpenTabIds]=useState(initialTabs.ids);
  const [selected,setSelected]=useState(initialTabs.selected);
  const tabsState=useRef({ids:openTabIds,selected});tabsState.current={ids:openTabIds,selected};
  const currentRequests=useRef(requests);currentRequests.current=requests;
  const documentEpoch=useRef(0);
  const [automaticRequests,setAutomaticRequests]=useState<string[]>([]);
  const openRequests=openTabIds.flatMap(id=>requests.find(r=>r.id===id)?[requests.find(r=>r.id===id)!]:[]);
  const hasOpenRequests=openRequests.length>0;
  const [emptyRequest]=useState(blank);
  const request = requests.find(r=>r.id===selected) ?? requests[0] ?? {...emptyRequest,collection:collections[0]?.name??emptyRequest.collection};
  const [query,setQuery]=useState('');
  const [tab,setTab]=useState('params');
  const [view,setView]=useState('body');
  const environment=environments.find(e=>e.id===environmentId)?.values??[];
  const setEnvironment=(values:Pair[])=>setEnvironments(current=>current.map(e=>e.id===environmentId?{...e,values}:e));
  const [auth,setAuth]=useState<Record<string,{type:string;user:string;secret:string}>>({});
  const [results,setResults]=useState<Record<string,{response:Response;checks:ReturnType<typeof assertions>}>>({});
  const [history,setHistory]=useState<{name:string;status:number;time:string}[]>([]);
  const [running,setRunning]=useState(false);
  const [error,setError]=useState(initial.error);
  const [notice,setNotice]=useState('');
  const liveDocument={version:3 as const,requests,collections,environments,activeEnvironment:environments.find(e=>e.id===environmentId)?.name??''};
  const persistence=useWorkspacePersistence(initial.document,liveDocument,file=>{setDisk(file);setDiskChanged(false);});
  const savedIds=new Set(persistence.saved.requests.map(request=>request.id));
  const libraryRequests=requests.filter(request=>savedIds.has(request.id));
  const dirty=persistence.dirty;
  const requestDirty=persistence.requestDirty(request);
  function openRequest(id:string){setOpenTabIds(current=>current.includes(id)?current:[...current,id]);setSelected(id);setSurface('requests');const r=requests.find(r=>r.id===id);const c=collections.find(c=>c.name===r?.collection);if(c)setTreeTarget({collection:c.id,path:r?.folder??''});}
  async function closeRequest(id:string){
    const version=documentEpoch.current;
    if(!persistence.isSaved(id)&&nativeRequestOwner.current===id)cancel();
    await persistence.flush();if(version!==documentEpoch.current)return;
    if(!persistence.isSaved(id)){
      setRequests(current=>current.filter(request=>request.id!==id));
      setAuth(current=>{const next={...current};delete next[id];return next;});
      setAttachments(current=>{const next={...current};delete next[id];return next;});
      setResults(current=>{const next={...current};delete next[id];return next;});
    }
    const current=tabsState.current;const next=current.ids.filter(value=>value!==id);
    const active=current.selected===id?next[Math.max(0,current.ids.indexOf(id)-1)]??'':current.selected;
    tabsState.current={ids:next,selected:active};setOpenTabIds(next);setSelected(active);if(!next.length)setSurface('overview');
  }
  function showNewCollection(){setNameDialog({action:'newCollection',target:{collection:'',path:''}});setNodeDraft(`Collection ${collections.length+1}`);setNodeError('');}
  function showNewFolder(){const c=collections.find(c=>c.id===treeTarget?.collection)??collection??collections[0];if(c)treeAction('newFolder',{collection:c.id,path:treeTarget?.collection===c.id?treeTarget.path:''});}
  function activateEnvironment(id:string){setEnvironmentId(id);void persistence.saveActiveEnvironment(environments.find(e=>e.id===id)?.name??'');}
  async function saveCurrentRequest(){if(!hasOpenRequests||surface!=='requests')return;setError('');await persistence.saveRequest(request);}
  useEffect(()=>{const valid=openTabIds.filter(id=>requests.some(r=>r.id===id));if(valid.length!==openTabIds.length)setOpenTabIds(valid);if(valid.length&&!valid.includes(selected))setSelected(valid[0]);if(!valid.length&&surface==='requests')setSurface('overview');storeRequestTabs(persistence.saved.requests,valid.filter(id=>savedIds.has(id)),selected);},[requests,openTabIds,selected,persistence.saved]);
  const epoch=useRef(0);
  const nativeRequestId=useRef<string|null>(null);
  const nativeRequestOwner=useRef<string|null>(null);
  const cancel=()=>{epoch.current++;setRunning(false);const requestId=nativeRequestId.current;nativeRequestId.current=null;nativeRequestOwner.current=null;if(requestId)void invokeCommand('api_cancel_request',{requestId}).catch(()=>undefined);};
  const upload=useRef<HTMLInputElement>(null);
  const {requestConfirmation,confirmationDialog}=useConfirmation();
  useEffect(()=>()=>{epoch.current++;if(nativeRequestId.current)void invokeCommand('api_cancel_request',{requestId:nativeRequestId.current}).catch(()=>undefined);},[]);
  const overviewNewRequest=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(!requests.length&&surface==='overview')overviewNewRequest.current?.focus();},[requests.length,surface]);
  const update=(changes:Partial<Request>)=>{setRequests(current=>current.map(r=>r.id===request.id?{...r,...changes}:r));setNotice('');setGenerated('');};
  const credentials=auth[request?.id]??{type:'none',user:'',secret:''};
  const updateAuth=(changes:Partial<typeof credentials>)=>setAuth({...auth,[request.id]:{...credentials,...changes}});
  const result=results[request?.id];
  const collection=collections.find(c=>c.name===request.collection);
  const transport=network[collection?.id??'']??defaultTransport();
  const uploadState={...transport,...attachments[request.id]};
  const setUploadState=(value:TransportOptions)=>setAttachments(current=>({...current,[request.id]:{bodyBase64:value.bodyBase64,multipart:value.multipart}}));
  const scopes:Scope[]=[...(collection?[collection]:[]),...(collection?.folders.filter(f=>request.folder===f.name||request.folder.startsWith(f.name+'/')).sort((a,b)=>a.name.split('/').length-b.name.split('/').length)??[])];
  const authorization=(id:string)=>{const c=auth[id];return !c||c.type==='none'?'':c.type==='bearer'?`Bearer ${c.secret}`:`Basic ${btoa(Array.from(new TextEncoder().encode(`${c.user}:${c.secret}`),b=>String.fromCharCode(b)).join(''))}`;};
  async function send(batch=false,target?:TreeTarget) {
    if(!requests.length)return;
    const generation=++epoch.current;setRunning(true);setError('');setNotice('');setRunner([]);
    let vars={...runtime};let env=[...environment];
    try {
      const items=batch?libraryRequests.filter(r=>r.collection===(target?collections.find(c=>c.id===target.collection)?.name:request.collection)&&(!target||inside(r.folder,target.path))):[target?.request?requests.find(r=>r.id===target.request)??request:request];
      const runnable=items.filter(item=>!batch||!collections.find(c=>c.name===item.collection)?.folders.some(f=>f.ignored&&inside(item.folder,f.name)));
      const data=batch?parseRunData(runData,runDataName):[{}];const repeat=batch?iterations:1;
      if(!Number.isInteger(repeat)||repeat<1||repeat>100||items.length*data.length*repeat>10000)throw new Error('迭代次数须为 1～100，单次运行最多 10000 个请求。');
      let iteration=0;for(let pass=0;pass<repeat;pass++)for(const row of data){iteration++;vars={...vars,...row};
      for(const item of runnable){
        if(generation!==epoch.current)break;
        const c=collections.find(c=>c.name===item.collection);const inherited=c?.folders.filter(f=>item.folder===f.name||item.folder.startsWith(f.name+'/')).sort((a,b)=>a.name.split('/').length-b.name.split('/').length)??[];
        try {
          nativeRequestOwner.current=item.id;nativeRequestId.current=crypto.randomUUID();
          const outcome=await execute(item,[...(c?[c]:[]),...inherited],env,vars,authorization(item.id),()=>generation!==epoch.current,nativeRequestId.current,{...(network[c?.id??'']??defaultTransport()),...attachments[item.id],collectionKey:c?.id??item.collection});
          if(generation!==epoch.current)return;
          vars=outcome.variables;env=[...env.filter(v=>!v.enabled),...Object.entries(outcome.environment).map(([key,value])=>({...env.find(v=>v.key===key),key,value:String(value),enabled:true}))];
          setConsoleLogs(current=>[...current,...outcome.logs].slice(-200));setRuntime(vars);setEnvironment(env);
          const status=outcome.skipped?'已跳过':`${outcome.response.status} · ${outcome.checks.filter(c=>c.passed).length}/${outcome.checks.length} tests`;
          setRunner(current=>[...current,{name:item.name,status,iteration,passed:outcome.skipped?undefined:outcome.response.status<400&&outcome.checks.every(c=>c.passed),checks:outcome.checks.map(c=>({name:c.name,passed:c.passed}))}]);
          if(!outcome.skipped){setResults(current=>({...current,[item.id]:{response:outcome.response,checks:outcome.checks}}));setHistory(current=>[{name:item.name,status:outcome.response.status,time:new Date().toLocaleTimeString()},...current].slice(0,50));}
        }catch(e){if(generation!==epoch.current)return;const message=e instanceof Error?e.message:'请求失败';setRunner(current=>[...current,{name:item.name,status:message,iteration,passed:false}]);if(!batch)throw e;}
      }
      }
    }catch(e){if(generation===epoch.current)setError(e instanceof Error?e.message:'请求无法完成。');}
    finally{if(generation===epoch.current){setRunning(false);nativeRequestId.current=null;nativeRequestOwner.current=null;}}
  }
  const replaceDocument=(doc:ReturnType<typeof loadDocument>,file:DiskDocument|null=null)=>{
    cancel();documentEpoch.current++;setAutomaticRequests([]);persistence.reset(doc,file);setDisk(file);setOpenTabIds(doc.requests[0]?[doc.requests[0].id]:[]);setSurface(doc.requests.length?'requests':'overview');
    setRequests(doc.requests);setCollections(doc.collections);setEnvironments(doc.environments);setSelected(doc.requests[0]?.id??'');setEnvironmentId(doc.activeEnvironment===undefined?doc.environments[0]?.id??'':doc.environments.find(e=>e.name===doc.activeEnvironment)?.id??'');setRuntime({});setResults({});setAuth({});setAttachments({});setNetwork({});setGenerated('');
  };
  useEffect(()=>{
    if(!disk||!active||diskChanged)return;
    let alive=true;let pending=false;
    const timer=setInterval(()=>{if(pending||document.hidden)return;pending=true;void apiCollectionFileVersion(disk.id).then(version=>{if(alive&&version!==disk.version)setDiskChanged(true);}).catch(()=>{if(alive)setDiskChanged(true);}).finally(()=>{pending=false;});},3000);
    return()=>{alive=false;clearInterval(timer);};
  },[disk?.id,disk?.version,active,diskChanged]);
  const appendDocument=(doc:ReturnType<typeof loadDocument>)=>{
    const names=new Set(collections.map(c=>c.name));for(const c of doc.collections){const original=c.name;let suffix=2;while(names.has(c.name))c.name=`${original} (${suffix++})`;names.add(c.name);for(const r of doc.requests)if(r.collection===original)r.collection=c.name;}
    setRequests(current=>[...current,...doc.requests]);setCollections(current=>[...current,...doc.collections]);setEnvironments(current=>[...current,...doc.environments]);setAutomaticRequests(current=>[...current,...doc.requests.map(request=>request.id)]);if(doc.requests[0])openRequest(doc.requests[0].id);
  };
  async function openDisk(){
    if(dirty&&!await requestConfirmation({title:'打开集合文件',message:'将替换当前工作区未保存的内容。是否继续？',destructive:true}))return;
    setFileBusy(true);setError('');
    try{const file=await openApiCollectionFile();if(!file)return;const doc=importFile(file.text,file.name);let native=false;try{native=[1,2,3].includes(JSON.parse(file.text).version);}catch{/* Other formats are imported without overwriting their source. */}replaceDocument(doc,native?file:null);setDiskChanged(false);setNotice(native?`已打开 ${file.name}`:`已导入 ${file.name}，可通过请求保存图标保留修改。`);}
    catch(e){setError(e instanceof Error?e.message:'打开集合失败。');}finally{setFileBusy(false);}
  }
  async function reloadDisk(){
    if(!disk)return;
    if(dirty&&!await requestConfirmation({title:'重新载入集合',message:'文件内容将替换当前未保存的草稿。是否继续？',destructive:true}))return;
    setFileBusy(true);
    try{const next=await reloadApiCollectionFile(disk.id);const doc=importFile(next.text,next.name);replaceDocument(doc,next);setDiskChanged(false);setError('');}
    catch(e){setError(e instanceof Error?e.message:'重新载入失败。');}finally{setFileBusy(false);}
  }
  const generate=()=>{try{setGeneratedName('request.txt');setGenerated(generateCode(preview(request,scopes,environment,runtime,authorization(request.id)),codeTarget));}catch(e){setError(e instanceof Error?e.message:'生成失败');}};
  const responseView=useMemo(()=>{if(!result)return {text:'',error:''};try{return {text:responseMode==='raw'&&!jsonPath.trim()?result.response.body:queryJson(result.response.body,jsonPath),error:''};}catch(error){return {text:result.response.body,error:jsonPath.trim()?(error instanceof Error?error.message:'JSON query failed'):''};}},[result?.response.body,jsonPath,responseMode]);
  const responseText=responseView.text;const responseError=responseView.error;
  const responseIsJson=useMemo(()=>{try{JSON.parse(responseText);return true;}catch{return false;}},[responseText]);

  async function removeScope(c:Collection, folder?:Scope){
    if(!await requestConfirmation({title:folder?'删除 Folder':'删除 Collection',message:'将删除其中的全部请求。保存后会更新本机集合。',destructive:true}))return;
    const removed=new Set(requests.filter(r=>r.collection===c.name&&(!folder||inside(r.folder,folder.name))).map(r=>r.id));
    setRequests(current=>current.filter(r=>!removed.has(r.id)));
    setCollections(current=>current.map(item=>item.id===c.id&&folder?{...item,folders:item.folders.filter(f=>!inside(f.name,folder.name))}:item).filter(item=>folder||item.id!==c.id));
    setSelected(current=>removed.has(current)?'':current);
    setAuth(current=>Object.fromEntries(Object.entries(current).filter(([id])=>!removed.has(id))));
    setAttachments(current=>Object.fromEntries(Object.entries(current).filter(([id])=>!removed.has(id))));
    setResults(current=>Object.fromEntries(Object.entries(current).filter(([id])=>!removed.has(id))));
    if(!folder)setNetwork(current=>{const next={...current};delete next[c.id];return next;});
    if(treeTarget?.collection===c.id&&(!folder||inside(treeTarget.path,folder.name)))setTreeTarget(folder?{collection:c.id,path:''}:null);
    setScopeDialog(null);setError('');setNotice(folder?'文件夹已删除':'集合已移除');
  }
  async function removeRequest(item:Request) {
    if(!await requestConfirmation({title:'删除请求',message:`删除“${item.name}”？保存后会更新本地集合。`,confirmLabel:'删除',destructive:true}))return;
    setRequests(current=>current.filter(r=>r.id!==item.id));
    setSelected(current=>current===item.id?'':current);
    setAuth(current=>{const next={...current};delete next[item.id];return next;});
    setAttachments(current=>{const next={...current};delete next[item.id];return next;});
    setResults(current=>{const next={...current};delete next[item.id];return next;});
    setError('');setNotice('请求已删除');
  }
  function createRequest(){
    const target=collections.find(c=>c.id===treeTarget?.collection);const path=target&&folderPaths(target).includes(treeTarget?.path??'')?treeTarget?.path??'':'';const next={...blank(),collection:target?.name??request.collection,folder:path};
    if(target&&path&&!target.folders.some(f=>f.name===path))setCollections(current=>current.map(c=>c.id===target.id?{...c,folders:[...c.folders,scope(path)]}:c));
    if(!collections.some(c=>c.name===next.collection))setCollections(current=>[...current,{...scope(next.collection),folders:[]}]);
    setRequests(current=>[...current,next]);openRequest(next.id);setSurface('requests');setNotice('');
  }
  function duplicateRequest(item:Request){const next={...structuredClone(item),id:crypto.randomUUID(),name:item.name+' 副本'};setRequests(current=>[...current,next]);openRequest(next.id);}
  function treeAction(action:TreeAction,target:TreeTarget){
    const c=collections.find(c=>c.id===target.collection);if(!c)return;
    const item=target.request?requests.find(r=>r.id===target.request):undefined;
    const f=target.path?c.folders.find(f=>f.name===target.path):undefined;
    if(['newRequest','newFolder','rename'].includes(action)){setNameDialog({action,target});setNodeDraft(action==='rename'?(item?.name??(target.path?target.path.split('/').slice(-1)[0]!:c.name)):'');setNodeError('');return;}
    if(action==='info'){setInfo(target);return;}
    if(action==='ignore'){setCollections(current=>current.map(item=>item.id!==c.id?item:{...item,folders:f?item.folders.map(folder=>folder.id===f.id?{...folder,ignored:!folder.ignored}:folder):[...item.folders,{...scope(target.path),ignored:true}]}));return;}
    if(action==='copy'){const items=libraryRequests.filter(r=>r.collection===c.name&&inside(r.folder,target.path));const text=serializeDocument({version:3,requests:items,collections:[{...c,folders:c.folders.filter(f=>inside(f.name,target.path))}],environments:[]});void copyToolText(text).then(()=>setNotice('配置已复制')).catch(()=>setError('无法写入剪贴板。'));return;}
    if(action==='settings'){if(target.path&&!f){const next=scope(target.path);setCollections(current=>current.map(old=>old.id===c.id?{...old,folders:[...old.folders,next]}:old));setScopeDialog({collection:c.id,folder:next.id});}else setScopeDialog({collection:c.id,folder:f?.id});return;}
    if(action==='run'){const first=target.request??libraryRequests.find(r=>r.collection===c.name&&inside(r.folder,target.path))?.id;if(first&&!hasOpenRequests)openRequest(first);setSurface('requests');setView('runner');void send(!target.request,target);return;}
    if(action==='clone'){if(item){duplicateRequest(item);}else{const next=cloneNode(collections,libraryRequests,c.id,target.path);const created=next.requests.filter(request=>!savedIds.has(request.id));setRequests([...next.requests,...requests.filter(request=>!savedIds.has(request.id))]);setCollections(next.collections);setAutomaticRequests(current=>[...current,...created.map(request=>request.id)]);}return;}
    if(action==='delete'){if(item)void removeRequest(item);else void removeScope(c,target.path?f??scope(target.path):undefined);return;}
    const items=libraryRequests.filter(r=>r.collection===c.name&&inside(r.folder,target.path));
    if(!hasOpenRequests){if(items[0])openRequest(items[0].id);else setArtifactDialog(true);}setSurface('requests');setTab('code');
    if(action==='export'){setGeneratedName('openapi.json');setGenerated(exportOpenApi({version:2,requests:items,collections:[c],environments:[]}));}
    if(action==='docs'){setGeneratedName('api-documentation.md');setGenerated(['# '+(target.path||c.name),c.docs,...c.folders.filter(f=>inside(f.name,target.path)).flatMap(f=>['## '+f.name,f.docs]),...items.flatMap(r=>['## '+r.name,'`'+r.method+' '+r.url+'`',r.docs])].join('\n\n'));}
  }
  function commitNode(){
    if(!nameDialog)return;try{const name=nodeName(nodeDraft);const {action,target}=nameDialog;if(action==='newCollection'){if(collections.some(c=>c.name===name))throw new Error('集合名称已存在。');const created={...scope(name),folders:[]};setCollections(current=>[...current,created]);setTreeTarget({collection:created.id,path:''});setNameDialog(null);return;}const c=collections.find(c=>c.id===target.collection);if(!c)throw new Error('集合已不存在。');
    if(action==='rename'){if(target.request)setRequests(current=>current.map(r=>r.id===target.request?{...r,name}:r));else {const next=renameNode(collections,requests,c.id,target.path,name);setCollections(next.collections);setRequests(next.requests);}}
    if(action==='newFolder'){const path=target.path?target.path+'/'+name:name;if(path.split('/').length>32||c.folders.length>=500)throw new Error('文件夹最多 32 层、每集合最多 500 个。');if(c.folders.some(f=>f.name===path))throw new Error('同级文件夹已存在。');setCollections(current=>current.map(item=>item.id===c.id?{...item,folders:[...item.folders,scope(path)]}:item));setTreeTarget({collection:c.id,path});}
    if(action==='newRequest'){if(target.path&&!c.folders.some(f=>f.name===target.path))setCollections(current=>current.map(item=>item.id===c.id?{...item,folders:[...item.folders,scope(target.path)]}:item));if(requests.length>=500)throw new Error('工作区最多 500 个请求。');const next={...blank(),name,collection:c.name,folder:target.path};setRequests([...requests,next]);openRequest(next.id);setSurface('requests');}
    setNameDialog(null);
    }catch(e){setNodeError(e instanceof Error?e.message:'操作失败。');}
  }
  useEffect(()=>{
    if(!automaticRequests.length)return;const version=documentEpoch.current;const ids=new Set(automaticRequests);
    const items=requests.filter(request=>ids.has(request.id));setAutomaticRequests(current=>current.filter(id=>!ids.has(id)));
    void persistence.saveRequests(items).then(saved=>{if(saved!==false||version!==documentEpoch.current)return;
      const retained=items.filter(item=>currentRequests.current.some(request=>request.id===item.id));
      if(retained.length){setOpenTabIds(current=>[...new Set([...current,...retained.map(item=>item.id)])]);setSelected(retained[0].id);setSurface('requests');}
    });
  },[automaticRequests]);
  const responseTools=(onExpand?:()=>void)=><ResponseTools response={result?.response} running={running} view={view} mode={responseMode} onMode={setResponseMode} path={jsonPath} onPath={setJsonPath} isJson={responseIsJson} onFold={mode=>setJsonFold(current=>({mode,version:current.version+1}))} text={responseText} onError={setError} onExpand={onExpand}/>;
  const responseContent=<>{view==='runner'?<><div className="api-runner-controls"><label>迭代次数<input type="number" aria-label="迭代次数" min="1" max="100" value={iterations} disabled={running} onChange={e=>setIterations(Number(e.target.value))}/></label><label>数据文件<input type="file" aria-label="运行数据文件" disabled={running} accept=".json,.csv" onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;try{if(file.size>1024*1024)throw new Error('数据文件超过 1 MiB。');const text=await file.text();parseRunData(text,file.name);setRunData(text);setRunDataName(file.name);}catch(error){setError(error instanceof Error?error.message:'读取数据失败');}}}/></label><SelectMenu ariaLabel="运行报告格式" value={reportFormat} options={[{value:'json',label:'JSON'},{value:'html',label:'HTML'},{value:'junit',label:'JUnit XML'}]} onChange={setReportFormat}/><Button disabled={!runner.length} onClick={()=>{setGeneratedName(reportFormat==='junit'?'api-report.xml':`api-report.${reportFormat}`);setGenerated(runReport(runner,reportFormat));setTab('code');}}>生成报告</Button></div><div className="api-history">{runner.map((r,i)=><div key={i}><span>{r.iteration??1}</span><span>{r.name}</span><strong>{r.status}</strong></div>)}</div></>:view==='console'?<pre>{consoleLogs.join('\n')||'暂无脚本输出'}</pre>:view==='history'?<div className="api-history">{history.length?history.map((h,i)=><div key={i}><span>{h.time}</span><strong>{h.status}</strong><span>{h.name}</span></div>):<p>尚无请求记录</p>}</div>:!result?<div className="api-empty" data-running={running}><div className="api-empty-symbol"><Icon name={running?'refreshCw':'code'}/></div><strong>{running?'正在等待响应':'等待响应'}</strong>{!running&&<Button variant="ghost" onClick={()=>urlInput.current?.focus()}><Icon name="edit"/>编辑请求</Button>}</div>:view==='tests'?<div className="api-checks">{result.checks.length?result.checks.map((check,i)=><p key={i}>{check.passed?'✓ 通过':'× 失败'} · {check.name}</p>):<p>此请求尚未设置断言</p>}</div>:view==='body'&&result.response.isBinary?<BinaryResponse response={result.response}/>:<>{responseError&&<p role="status" className="api-error api-response-error">{responseError}</p>}{view==='headers'?<pre tabIndex={0}>{result.response.headers.map(([k,v])=>`${k}: ${v}`).join('\n')}</pre>:responseMode==='pretty'&&responseIsJson?<JsonBody key={jsonFold.version} text={responseText} fold={jsonFold.mode}/>:<pre tabIndex={0}>{responseText}</pre>}</>}</>;
  return <section onKeyDown={event=>{if(event.target instanceof Element&&event.target.closest('dialog'))return;if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault();event.stopPropagation();if(!running&&hasOpenRequests&&surface==='requests')void send();}if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();event.stopPropagation();void saveCurrentRequest();}}} ref={layout.root} className="api-workspace" aria-busy={persistence.pending} data-surface={surface} data-compact={layout.compact} data-resizing={layout.resizing} data-sidebar-visible={sidebarVisible} aria-label="API 测试工作区">
    <aside className="api-library" hidden={!sidebarVisible||surface==='environments'}>
      <div className="api-library-title"><strong>Collections</strong><span className="api-library-count">{collections.length}</span><div className="api-library-toolbar"><IconButton label="新建集合" onClick={showNewCollection}><Icon name="stackedHexagon"/></IconButton><IconButton label="新建文件夹" disabled={!collections.length} onClick={showNewFolder}><Icon name="folderPlus"/></IconButton><IconButton label="新建请求" onClick={createRequest}><Icon name="filePlus"/></IconButton></div><div className="api-search-reveal" data-active={!!query}><IconButton label="搜索请求" onClick={()=>searchInput.current?.focus()}><Icon name="search"/></IconButton><input ref={searchInput} aria-label="搜索请求" placeholder="搜索请求…" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setQuery('');e.currentTarget.blur();}}}/></div></div>
      <CollectionTree collections={collections} requests={libraryRequests} selected={hasOpenRequests?request.id:''} query={query} onTarget={setTreeTarget} running={running} onSelect={id=>{openRequest(id);setError('');}} onAction={treeAction} dirtyIds={new Set(requests.filter(persistence.requestDirty).map(r=>r.id))}/>
      <input hidden ref={upload} type="file" accept=".json,.bru,.yaml,.yml" onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;try{if(file.size>5*1024*1024)throw new Error('文件超过 5 MiB。');appendDocument(importFile(await file.text(),file.name));}catch(e){setError(e instanceof Error?e.message:'导入失败。');}}}/>
    </aside>
    <main className="api-editor" data-surface={surface}>
      <header className="api-heading"><div className="api-heading-title"><span className="api-app-icon"><Icon name={hasOpenRequests?'stackedHexagon':'api'}/></span><h2>{hasOpenRequests?collection?.name??'API 测试':'API 测试'}</h2></div><div className="api-heading-actions"><div className="api-environment"><Icon name="globe"/><SelectMenu ariaLabel="当前环境" value={environmentId} options={[{value:'',label:'无环境'},...environments.map(e=>({value:e.id,label:e.name}))]} onChange={activateEnvironment}/></div>{hasOpenRequests&&<IconButton label="管理环境" aria-pressed={surface==='environments'} onClick={()=>setSurface(surface==='environments'?(hasOpenRequests?'requests':'overview'):'environments')}><Icon name="settings"/></IconButton>}</div></header>
      {disk&&<div className="api-disk-status" data-changed={diskChanged}><Icon name="file"/><span>{disk.name}{diskChanged?' · 外部已修改':''}</span><Button disabled={fileBusy||running} variant="ghost" onClick={()=>void reloadDisk()}>重新载入</Button></div>}
      {hasOpenRequests?<RequestTabs requests={openRequests} selected={request.id} onSelect={openRequest} onClose={closeRequest} onCreate={createRequest} onRename={id=>{const item=requests.find(request=>request.id===id);const owner=collections.find(collection=>collection.name===item?.collection);if(item&&owner)treeAction('rename',{collection:owner.id,path:item.folder,request:id});}} isDirty={persistence.requestDirty}/>:<div className="api-surface-tabs"><button aria-pressed={surface!=='environments'} onClick={()=>setSurface('overview')}><Icon name="house"/>总览</button><button aria-pressed={surface==='environments'} onClick={()=>setSurface('environments')}><Icon name="globe"/>环境</button><IconButton ref={overviewNewRequest} label="新建请求标签" onClick={createRequest}><Icon name="plus"/></IconButton></div>}
      {!hasOpenRequests&&surface!=='environments'&&<WorkspaceOverview collections={collections} requests={libraryRequests} environmentCount={environments.length} onCreate={showNewCollection} onOpen={()=>void openDisk()} onImport={()=>upload.current?.click()} onCollection={id=>{setTreeTarget({collection:id,path:''});setScopeDialog({collection:id});}}/>}
      <div hidden={surface!=='environments'} className="api-env-surface"><EnvironmentManager sidebarVisible={sidebarVisible} environments={environments} activeId={environmentId} onActivate={activateEnvironment} onChange={next=>{setEnvironments(next);void persistence.saveEnvironments(next);}} onDelete={async id=>{if(!await requestConfirmation({title:'删除环境',message:'将删除此环境及其中的全部变量。',destructive:true}))return false;const next=environments.filter(e=>e.id!==id);setEnvironments(next);void persistence.saveEnvironments(next);if(environmentId===id)setEnvironmentId('');return true;}} onClose={()=>setSurface(hasOpenRequests?'requests':'overview')}/></div>
      <div className="api-request-toolbar" hidden={surface!=='requests'||!hasOpenRequests}>
      <form className="api-address" onSubmit={e=>{e.preventDefault();if(!running)void send();}}><div className="api-address-method" data-method={request.method}><SelectMenu ariaLabel="请求方法" value={request.method} options={METHODS.map(value=>({value,label:value}))} onChange={method=>update({method})}/></div><input ref={urlInput} aria-label="请求地址" placeholder="https://api.example.com" value={request.url} onChange={e=>update({url:e.target.value})}/><div className="api-address-actions"><IconButton label="生成请求代码" onClick={()=>setCodeDialog(true)}><Icon name="code"/></IconButton><IconButton label="复制请求" onClick={()=>duplicateRequest(request)}><Icon name="copy"/></IconButton><IconButton label="保存请求" title="保存请求至当前集合" data-dirty={requestDirty} disabled={fileBusy||persistence.pending} onClick={()=>void saveCurrentRequest()}><Icon name="save"/></IconButton></div>{running?<Button className="api-send" onClick={cancel}><Icon name="stop"/>取消</Button>:<Button className="api-send" variant="primary" aria-label="发送请求" type="submit"><Icon name="send"/>发送</Button>}</form>
      </div>
      <div hidden={surface!=='requests'||!hasOpenRequests} className="api-panes" ref={layout.panes} data-wide={layout.wide} data-collapsed={layout.share===0?'request':layout.share===100?'response':undefined} style={{'--api-request-share':`${layout.share}%`,'--api-request-ratio':layout.share/100} as CSSProperties}>
      <section className="api-request" aria-label="请求编辑区">
      <ApiTabs label="请求编辑" value={tab} onChange={setTab} options={[
        {value:'params',label:'参数',count:request.params.filter(p=>p.enabled&&p.key).length},
        {value:'headers',label:'请求头',count:request.headers.filter(p=>p.enabled&&p.key).length},
        {value:'body',label:'请求体',modified:request.bodyType!=='none'},
        {value:'auth',label:'认证',modified:credentials.type!=='none'},
        {value:'env',label:'环境'},{value:'tests',label:'断言'},
        {value:'preScript',label:'Pre Script',modified:!!request.preScript.trim()},
        {value:'postScript',label:'Post Script',modified:!!request.postScript.trim()},
        {value:'scriptTests',label:'Tests',modified:!!request.tests.trim()},
        {value:'docs',label:'文档'},{value:'code',label:'代码'},{value:'network',label:'网络'}
      ]}/>
      <div className="api-input-panel" key={`${request.id}:${tab}`}>

        {tab==='params'&&<Rows label="查询参数" rows={request.params} onChange={params=>update({params})}/>}
        {tab==='headers'&&<Rows headers label="请求头" rows={request.headers} onChange={headers=>update({headers})}/>}
        {tab==='env'&&<div className="api-env-request-summary"><Icon name="globe"/><strong>{environments.find(e=>e.id===environmentId)?.name??'无环境'}</strong><span>{environment.filter(v=>v.enabled&&v.key).length} 个已启用变量</span><Button variant="ghost" onClick={()=>setSurface('environments')}><Icon name="settings"/>管理环境与敏感变量</Button></div>}
        {tab==='body'&&<><SelectMenu ariaLabel="请求体格式" value={request.bodyType} options={[['none','无请求体'],['json','JSON'],['text','Text'],['form','URL encoded'],['multipart','Multipart'],['binary','Binary']].map(([value,label])=>({value,label}))} onChange={bodyType=>update({bodyType})}/>{['multipart','binary'].includes(request.bodyType)&&<UploadEditor type={request.bodyType} value={uploadState} onChange={setUploadState} onError={setError}/>}<>{!['none','multipart','binary'].includes(request.bodyType)&&<CodeInput label="请求体" language={request.bodyType==='json'?'JSON':request.bodyType==='form'?'URL encoded':'Text'} placeholder={request.bodyType==='form'?'key=value&name=duo':'输入请求正文'} value={request.body} onChange={body=>update({body})}/>}</></>}
        {tab==='network'&&<TransportEditor value={transport} onChange={value=>setNetwork(current=>({...current,[collection?.id??'']:value}))} onError={setError} onClearCookies={()=>void invokeCommand('api_clear_cookies',{collectionKey:collection?.id??request.collection}).then(()=>setNotice('当前 Collection Cookie 已清空')).catch(e=>setError(e instanceof Error?e.message:'清空失败'))}/>}
        {tab==='auth'&&<div className="api-fields"><SelectMenu ariaLabel="认证方式" value={credentials.type} options={[['none','无认证'],['bearer','Bearer Token'],['basic','Basic Auth']].map(([value,label])=>({value,label}))} onChange={type=>updateAuth({type})}/>{credentials.type==='basic'&&<label>用户名<input autoComplete="off" value={credentials.user} onChange={e=>updateAuth({user:e.target.value})}/></label>}{credentials.type!=='none'&&<label>{credentials.type==='bearer'?'Token':'密码'}<input type="password" autoComplete="off" value={credentials.secret} onChange={e=>updateAuth({secret:e.target.value})}/></label>}</div>}
        {['preScript','postScript','scriptTests','docs'].includes(tab)&&<CodeInput label={tab} language={tab==='docs'?'Markdown':'JavaScript'} placeholder={tab==='preScript'?"req.setHeader('X-Trace', 'duo');":tab==='postScript'?"duo.setVar('token', res.body.token);":tab==='scriptTests'?"test('status', () => expect(res.status).to.equal(200));":'请求文档'} value={request[(tab==='scriptTests'?'tests':tab) as 'tests'|'preScript'|'postScript'|'docs']} onChange={value=>update({[tab==='scriptTests'?'tests':tab]:value})}/>}
        {tab==='code'&&<><div className="api-fields"><SelectMenu ariaLabel="代码语言" value={codeTarget} options={CODE_TARGETS} onChange={setCodeTarget}/><Button onClick={generate}>生成代码</Button></div>{generated&&<><CodeActions text={generated} name={generatedName} onError={setError}/><pre className="api-generated">{generated}</pre></>}</>}
        {tab==='tests' &&<div className="api-fields"><label>预期状态码<input type="number" min="100" max="599" placeholder="200" value={request.expectedStatus} onChange={e=>update({expectedStatus:e.target.value})}/></label><label>正文包含<input value={request.contains} onChange={e=>update({contains:e.target.value})}/></label></div>}
      </div>
      </section>
      <div className="api-pane-divider" {...layout.separatorProps}><span/></div>
      <section className="api-response" aria-label="响应"><div className="api-response-toolbar"><ApiTabs label="响应视图" value={view} onChange={setView} options={[{value:'body',label:'响应正文',content:'正文'},{value:'headers',label:'响应头',count:result?.response.headers.length},{value:'tests',label:'测试结果',content:'测试',count:result?.checks.length},{value:'history',label:'历史',count:history.length},{value:'console',label:'控制台'},{value:'runner',label:'运行结果',content:'运行结果'}]}/></div>
      {responseTools(()=>setResultDialog(true))}
      <div className="api-response-content" key={view}>
      {responseContent}

      </div></section>
      </div>
      {(error||persistence.error||notice)&&<div className="api-feedback">{(error||persistence.error)?<p className="api-error" role="alert"><Icon name="info"/>{error||persistence.error}</p>:<p role="status"><Icon name="check"/>{notice}</p>}</div>}
    </main>{resultDialog&&<ResponseResultDialog toolbar={responseTools()} onClose={()=>setResultDialog(false)}>{responseContent}</ResponseResultDialog>}{artifactDialog&&<Dialog title="生成的文件" className="api-code-dialog" onClose={()=>setArtifactDialog(false)} footer={<><CodeActions text={generated} name={generatedName} onError={setError}/><Button onClick={()=>setArtifactDialog(false)}>关闭</Button></>}><pre className="api-code-preview" tabIndex={0}>{generated}</pre></Dialog>}{codeDialog&&<RequestCodeDialog resolveRequest={()=>preview(request,scopes,environment,runtime,authorization(request.id))} onClose={()=>setCodeDialog(false)}/>} {scopeDialog&&(()=>{const c=collections.find(c=>c.id===scopeDialog.collection);const f=c?.folders.find(f=>f.id===scopeDialog.folder);if(!c)return null;return <Dialog className="api-scope-dialog" title={f?'Folder 设置':'Collection 设置'} onClose={()=>setScopeDialog(null)} footer={<><Button onClick={()=>{void persistence.saveScope(c.id);setScopeDialog(null);}}>完成</Button><Button variant="danger" onClick={()=>void removeScope(c,f)}>删除{f?' Folder':' Collection'}</Button>{!f&&<Button onClick={()=>{const folder=scope(`Folder ${c.folders.length+1}`);setCollections(current=>current.map(item=>item.id===c.id?{...item,folders:[...item.folders,folder]}:item));}}>新建 Folder</Button>}</>}><ScopeEditor value={f??c} onChange={value=>{setCollections(current=>current.map(item=>item.id!==c.id?item:f?{...item,folders:item.folders.map(old=>old.id===f.id?value:old)}:{...item,...value}));}} onRename={name=>{try{const next=renameNode(collections,requests,c.id,f?.name??'',name);setCollections(next.collections);setRequests(next.requests);setError('');}catch(e){return e instanceof Error?e.message:'重命名失败。';}}}/></Dialog>;})()}{info&&(()=>{const c=collections.find(c=>c.id===info.collection);if(!c)return null;return <Dialog title="节点信息" onClose={()=>setInfo(null)} footer={<Button onClick={()=>setInfo(null)}>完成</Button>}><dl className="api-node-info"><dt>集合</dt><dd>{c.name}</dd><dt>路径</dt><dd>{info.path||'根目录'}</dd><dt>请求</dt><dd>{requests.filter(r=>r.collection===c.name&&inside(r.folder,info.path)).length}</dd><dt>子文件夹</dt><dd>{c.folders.filter(f=>f.name!==info.path&&inside(f.name,info.path)).length}</dd></dl></Dialog>;})()}{nameDialog&&<Dialog title={nameDialog.action==='newCollection'?'新建集合':nameDialog.action==='newFolder'?'新建文件夹':nameDialog.action==='newRequest'?'新建请求':'重命名'} onClose={()=>setNameDialog(null)} initialFocusSelector="input" footer={<><Button onClick={()=>setNameDialog(null)}>取消</Button><Button variant="primary" onClick={commitNode}>确定</Button></>}><form className="api-node-form" onSubmit={e=>{e.preventDefault();commitNode();}}><label>名称<input aria-label="节点名称" value={nodeDraft} onChange={e=>{setNodeDraft(e.target.value);setNodeError('');}}/></label>{nodeError&&<p role="alert" className="api-error">{nodeError}</p>}</form></Dialog>}{confirmationDialog}
  </section>;
}
