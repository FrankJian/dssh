import {isTauri} from '@tauri-apps/api/core';
import {invokeCommand} from './tauri';

export async function downloadApiFile(name:string,contents:string,encoding:'utf8'|'base64'='utf8') {
  if(isTauri())return invokeCommand<boolean>('api_save_response_file',{request:{name,contents,encoding}});
  const data=encoding==='base64'?Uint8Array.from(atob(contents),character=>character.charCodeAt(0)):contents;
  const url=URL.createObjectURL(new Blob([data],{type:encoding==='base64'?'application/octet-stream':'text/plain;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=name;
  document.body.append(link);
  try {link.click();} finally {link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  return true;
}
