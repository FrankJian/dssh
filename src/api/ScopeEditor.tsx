import {useEffect,useState,type MouseEvent} from 'react';
import {ApiTabs} from './ApiTabs';
import {CodeInput} from './CodeInput';
import {Button} from '../ui/Button';
import {IconButton} from '../ui/IconButton';
import {Icon} from '../ui/Icon';
import {DownloadFileDialog,type DownloadFile} from './DownloadFileDialog';
import type {Scope} from './workspaceDocument';
import {Rows} from './KeyValueRows';
import {copyToolText} from '../services/toolsService';
export function ScopeEditor({value,onChange,onRename}:{value:Scope;onChange:(value:Scope)=>void;onRename?:(name:string)=>string|void}){
 const [error,setError]=useState('');
 const [tab,setTab]=useState('headers');
 const [name,setName]=useState(value.name.split('/').slice(-1)[0]??value.name);
 useEffect(()=>setName(value.name.split('/').slice(-1)[0]??value.name),[value.name]);
 return <div className="api-scope"><div className="api-fields"><label>名称<input value={name} onChange={e=>{setName(e.target.value);setError('');}} onBlur={()=>{if(name!==(value.name.split('/').slice(-1)[0]??value.name)){if(onRename)setError(onRename(name)??'');else onChange({...value,name});}}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}}}/></label>{error&&<p role="alert" className="api-error">{error}</p>}</div>
 <ApiTabs label="公共配置" value={tab} onChange={setTab} options={[['headers','请求头'],['variables','变量'],['preScript','Pre Script'],['postScript','Post Script'],['tests','Tests'],['docs','文档']].map(([value,label])=>({value,label}))}/>
 {tab==='headers'||tab==='variables'?<Rows headers={tab==='headers'} label={tab==='headers'?'公共请求头':'公共变量'} rows={value[tab]} onChange={rows=>onChange({...value,[tab]:rows})}/>:<CodeInput label={`公共 ${tab}`} language={tab==='docs'?'Markdown':'JavaScript'} value={value[tab as 'preScript'|'postScript'|'tests'|'docs']} onChange={text=>onChange({...value,[tab]:text})}/>}
 </div>;
}
export function CodeActions({text,name='response.txt',onError,disabled=false,compact=false,encoding='utf8'}:{text:string;name?:string;onError:(message:string)=>void;disabled?:boolean;compact?:boolean;encoding?:'utf8'|'base64'}){
 const [file,setFile]=useState<DownloadFile|null>(null);
 const [copied,setCopied]=useState(false);
 useEffect(()=>setCopied(false),[text]);
 useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(false),1800);return()=>clearTimeout(timer);},[copied]);
 const copy=()=>{setCopied(false);onError('');void copyToolText(text).then(()=>setCopied(true)).catch(()=>onError('复制失败，请重试或检查剪贴板权限。'));};
 const download=(event:MouseEvent<HTMLButtonElement>)=>{event.currentTarget.focus();onError('');setFile({name,text,encoding});};
 return <><div className="api-code-actions">{compact?<>{encoding==='utf8'&&<IconButton label="复制响应" disabled={disabled} onClick={copy}><Icon name={copied?'check':'copy'}/></IconButton>}<IconButton label={encoding==='base64'?'下载原始响应':'下载响应'} disabled={disabled} onClick={download}><Icon name="download"/></IconButton></>:<><Button variant="ghost" disabled={disabled} onClick={copy}>{copied?'已复制':'复制'}</Button><Button variant="ghost" disabled={disabled} onClick={download}>下载</Button></>}</div>{file&&<DownloadFileDialog file={file} onClose={()=>setFile(null)}/>}</>;
}
