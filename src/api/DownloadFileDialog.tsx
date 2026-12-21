import {useId,useState} from 'react';
import {Dialog} from '../ui/Dialog';
import {Button} from '../ui/Button';
import {downloadApiFile} from '../services/apiDownload';

export type DownloadFile={name:string;text:string;encoding:'utf8'|'base64'};
export function DownloadFileDialog({file,onClose}:{file:DownloadFile;onClose:()=>void}) {
 const id=useId();
 const [name,setName]=useState(file.name);
 const [error,setError]=useState('');
 const [saving,setSaving]=useState(false);
 async function save(){
  if(saving)return;
  const filename=name.trim();
  if(!filename||filename==='.'||filename==='..'||/[<>:"/\\|?*\u0000-\u001f]/.test(filename)||filename.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)){
   setError('请输入有效文件名，不要包含路径或特殊字符。');return;
  }
  setSaving(true);setError('');
  try{if(await downloadApiFile(filename,file.text,file.encoding))onClose();}
  catch(cause){setError(cause instanceof Error?cause.message:'下载失败，请重试。');}
  finally{setSaving(false);}
 }
 return <Dialog title="下载文件" className="api-download-dialog" initialFocusSelector="input" busy={saving} onClose={onClose} footer={<><Button disabled={saving} onClick={onClose}>取消</Button><Button variant="primary" type="submit" form={id} disabled={saving}>{saving?'正在保存…':'下载'}</Button></>}>
  <form id={id} className="api-download-form" onSubmit={event=>{event.preventDefault();void save();}}>
   <label>文件名<input aria-label="下载文件名" value={name} disabled={saving} maxLength={200} spellCheck={false} autoComplete="off" onFocus={event=>event.currentTarget.select()} onChange={event=>{setName(event.target.value);setError('');}} aria-invalid={!!error} aria-describedby={error?`${id}-error`:undefined}/></label>
   {error&&<p id={`${id}-error`} className="api-error" role="alert">{error}</p>}
  </form>
 </Dialog>;
}
