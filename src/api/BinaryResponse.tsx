import type {Response} from './model';
export function BinaryResponse({response}:{response:Response}){
 const mime=response.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1]?.split(';')[0]??'application/octet-stream';
 const data=response.bodyBase64??'';
 return <div className="api-binary-response"><span>{mime} · {response.size} bytes</span>{/^image\/(png|jpeg|gif|webp)$/.test(mime)&&<img alt="API 响应图片" src={`data:${mime};base64,${data}`}/>}</div>;
}
