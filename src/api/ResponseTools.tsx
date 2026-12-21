import {useRef} from 'react';
import {Icon} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
import {SegmentedControl} from '../ui/SegmentedControl';
import {CodeActions} from './ScopeEditor';
import type {Response} from './model';

type Props={response?:Response;running:boolean;view:string;mode:string;onMode:(value:string)=>void;path:string;onPath:(value:string)=>void;isJson:boolean;onFold:(mode:'expand'|'collapse')=>void;text:string;onError:(message:string)=>void;onExpand?:()=>void};
export function ResponseTools({response,running,view,mode,onMode,path,onPath,isJson,onFold,text,onError,onExpand}:Props){
 const search=useRef<HTMLInputElement>(null);
 return <div className="api-response-metadata" data-running={running}>
  <span className="api-response-label" aria-live="polite">{running&&<Icon name="refreshCw"/>}{running?'请求中':!response?'响应':''}</span>
  {response?<span className="api-metrics"><strong data-error={response.status>=400}>{response.status}</strong><span>{response.elapsedMs}<small> ms</small></span><span>{(response.size/1024).toFixed(2)}<small> KB</small></span></span>:<span className="api-metrics api-metrics--empty">—</span>}
  {response&&(view==='body'||view==='headers')&&<>
   {view==='body'&&!response.isBinary&&<>
    <SegmentedControl className="api-response-format" label="正文显示" value={mode} onChange={onMode} options={[{value:'pretty',label:'Pretty',content:<Icon name="code"/>},{value:'raw',label:'Raw',content:<Icon name="fileText"/>}]}/>
    {mode==='pretty'&&isJson&&<div className="api-response-fold-actions"><IconButton label="全部展开 JSON" onClick={()=>onFold('expand')}><Icon name="expand-all"/></IconButton><IconButton label="全部折叠 JSON" onClick={()=>onFold('collapse')}><Icon name="collapse-all"/></IconButton></div>}
    <div className="api-response-search" data-active={!!path}><IconButton label="搜索 JSON 路径" onClick={()=>search.current?.focus()}><Icon name="search"/></IconButton><input ref={search} aria-label="JSON 路径" placeholder="$.data.items[0]" value={path} onChange={event=>onPath(event.target.value)} spellCheck={false}/></div>
   </>}
   <CodeActions compact text={view==='headers'?response.headers.map(([key,value])=>`${key}: ${value}`).join('\n'):response.isBinary?response.bodyBase64??'':text} encoding={view==='body'&&response.isBinary?'base64':'utf8'} name={view==='headers'?'response-headers.txt':response.isBinary?'response.bin':isJson?'response.json':'response.txt'} onError={onError}/>
  </>}
  {onExpand&&<IconButton label="弹窗查看结果" disabled={!response&&['body','headers','tests'].includes(view)} onClick={event=>{event.currentTarget.focus();onExpand();}}><Icon name="externalWindow"/></IconButton>}
 </div>;
}
