import {useState} from 'react';
import {Dialog} from '../ui/Dialog';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {SelectMenu} from '../ui/SelectMenu';
import {CODE_TARGETS,generateCode} from './codegen';
import {CodeActions} from './ScopeEditor';
import type {WireRequest} from './scripts';
export function RequestCodeDialog({resolveRequest,onClose}:{resolveRequest:()=>WireRequest;onClose:()=>void}){
 const [target,setTarget]=useState('curl');
 const [copyError,setCopyError]=useState('');
 let text='',error='';
 try{text=generateCode(resolveRequest(),target);}catch(cause){error=cause instanceof TypeError?'请先填写有效的 HTTP(S) 请求地址。':cause instanceof Error?cause.message:'无法生成请求代码。';}
 const extension=target==='python'?'py':target==='go'?'go':target==='curl'?'sh':target==='http'?'http':'js';
 const filename=`request.${extension}`;
 return <Dialog title="生成请求代码" className="api-code-dialog" onClose={onClose} footer={<>
  <span className="api-code-filename" title={filename}><Icon name="fileCode"/>{filename}</span>
  <div className="api-code-footer-actions"><CodeActions text={text} name={filename} disabled={!!error} onError={setCopyError}/><Button onClick={onClose}>关闭</Button></div>
 </>}>
  <div className="api-code-toolbar"><span>语言</span><SelectMenu ariaLabel="代码语言" value={target} options={CODE_TARGETS} onChange={value=>{setTarget(value);setCopyError('');}}/></div>
  {!error&&copyError&&<p role="alert" className="api-error">{copyError}</p>}
  {error?<div className="api-code-empty" role="alert"><Icon name="info"/><p>{error}</p></div>:<pre className="api-code-preview" tabIndex={0} aria-label="请求代码">{text}</pre>}
 </Dialog>;
}
