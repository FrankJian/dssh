import {Button} from '../ui/Button';
import type {Response} from './model';
import {decodeBinary} from './transport';
export function BinaryResponse({response}:{response:Response}){
 const mime=response.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1]?.split(';')[0]??'application/octet-stream';
 const data=response.bodyBase64??'';
 return <div className="api-binary-response"><span>{mime} · {response.size} bytes</span><Button onClick={()=>{const bytes=decodeBinary(data);const url=URL.createObjectURL(new Blob([bytes],{type:mime}));const link=document.createElement('a');link.href=url;link.download='response.bin';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>下载原始响应</Button>{/^image\/(png|jpeg|gif|webp)$/.test(mime)&&<img alt="API 响应图片" src={`data:${mime};base64,${data}`}/>}</div>;
}
