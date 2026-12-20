export type UploadPart={name:string;value:string;filename?:string;contentType?:string;dataBase64?:string};
export type TransportOptions={timeoutMs:number;followRedirects:boolean;cookieJar:boolean;proxyUrl:string;proxyUsername:string;proxyPassword:string;caPem:string;identityPem:string;bodyBase64?:string;multipart:UploadPart[];collectionKey?:string};
export const defaultTransport=():TransportOptions=>({timeoutMs:30000,followRedirects:false,cookieJar:false,proxyUrl:'',proxyUsername:'',proxyPassword:'',caPem:'',identityPem:'',multipart:[]});
export async function readUpload(file:File){
 if(file.size>5*1024*1024)throw new Error('附件不能超过 5 MiB。');
 const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(binary);
}
export function decodeBinary(base64:string){const binary=atob(base64);return Uint8Array.from(binary,c=>c.charCodeAt(0));}
