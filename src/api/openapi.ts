import { blank, METHODS, type Pair, type Request } from './model.ts';
import { migrate, type WorkspaceDocument } from './workspaceDocument.ts';
type ObjectValue = Record<string, any>;
function object(value: unknown): ObjectValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {}; }
function resolve(document: ObjectValue, value: ObjectValue): ObjectValue {
 const visited = new Set<string>();
 while (value.$ref) {
  const ref = String(value.$ref);
  if (!ref.startsWith('#/') || visited.has(ref)) throw new Error('OpenAPI 引用必须是无循环的文档内引用。');
  visited.add(ref);
  let target: unknown = document;
  for (const part of ref.slice(2).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'))) {
   if (!target || typeof target !== 'object' || !Object.prototype.hasOwnProperty.call(target, part)) throw new Error(`OpenAPI 引用不存在：${ref}`);
   target = (target as ObjectValue)[part];
  }
  value = object(target);
 }
 return value;
}
function example(document: ObjectValue, raw: ObjectValue, depth = 0): unknown {
 if (depth > 12) return null;
 const schema = resolve(document, raw);
 if (schema.example !== undefined) return schema.example;
 if (schema.default !== undefined) return schema.default;
 if (schema.enum?.length) return schema.enum[0];
 if (schema.type === 'object' || schema.properties) return Object.fromEntries(Object.entries(object(schema.properties)).map(([key,value]) => [key, example(document, object(value), depth+1)]));
 if (schema.type === 'array') return [example(document, object(schema.items), depth+1)];
 if (schema.type === 'boolean') return false;
 if (schema.type === 'integer' || schema.type === 'number') return 0;
 return '';
}
function baseUrl(document: ObjectValue, operation: ObjectValue, path: ObjectValue): string {
 if (document.swagger === '2.0') return `${document.schemes?.[0] ?? 'https'}://${document.host ?? '{{host}}'}${document.basePath ?? ''}`;
 const server = operation.servers?.[0] ?? path.servers?.[0] ?? document.servers?.[0];
 if (!server) return '{{baseUrl}}';
 let url = String(server.url);
 for (const [key,value] of Object.entries(object(server.variables))) url = url.split(`{${key}}`).join(String(object(value).default ?? `{{${key}}}`));
 return url;
}
export function importOpenApi(document: ObjectValue): WorkspaceDocument {
 if (!(String(document.openapi ?? '').startsWith('3.') || document.swagger === '2.0') || !document.paths) throw new Error('请选择 OpenAPI 3.x 或 Swagger 2.0 文档。');
 const collection = String(document.info?.title ?? 'OpenAPI');
 const requests: Request[] = [];
 for (const [pathname, rawPath] of Object.entries(object(document.paths))) {
  const path = resolve(document, object(rawPath));
  for (const method of METHODS) {
   if (!path[method.toLowerCase()]) continue;
   const op = resolve(document, object(path[method.toLowerCase()]));
   let url = `${baseUrl(document,op,path).replace(/\/$/,'')}${pathname}`;
   const params: Pair[] = []; const headers: Pair[] = [];
   const combined = new Map<string,ObjectValue>();
   for (const raw of [...(path.parameters ?? []), ...(op.parameters ?? [])]) { const p=resolve(document,object(raw));combined.set(`${p.in}:${p.name}`,p); }
   let bodyType = 'none'; let body = '';
   for (const p of combined.values()) {
    const sample = p.example ?? example(document,object(p.schema ?? p)); const value=typeof sample==='object'?JSON.stringify(sample):String(sample??'');
    if (p.in === 'path') url=url.split(`{${p.name}}`).join(value ? encodeURIComponent(value) : `{{${p.name}}}`);
    else if (p.in === 'query' || p.in === 'header') (p.in === 'query' ? params : headers).push({key:String(p.name),value,enabled:!!p.required});
    else if (p.in === 'body') {bodyType='json';body=JSON.stringify(sample,null,2);}
    else if (p.in === 'formData') throw new Error('此 Swagger 文档含文件/表单字段，请使用 OpenAPI 3.x 的请求体定义。');
    else throw new Error(`尚未支持的 OpenAPI 参数位置：${p.in}`);
   }
   if (op.requestBody) {
    const req=resolve(document,object(op.requestBody));const content=object(req.content);
    const mime=Object.keys(content).find(k=>k==='application/json')??Object.keys(content)[0];
    if (mime) {const media=object(content[mime]); const samples=object(media.examples); const first=Object.values(samples)[0];
     const value=media.example??(first?resolve(document,object(first)).value:undefined)??example(document,object(media.schema));
     if (mime==='application/x-www-form-urlencoded') {bodyType='form';body=new URLSearchParams(Object.entries(object(value)).map(([key,value])=>[key,String(value)])).toString();}
     else if (mime==='multipart/form-data'||mime==='application/octet-stream') throw new Error('该 OpenAPI 文档包含文件请求体，请先在请求体编辑器中配置文件。');
     else {bodyType=mime.includes('json')?'json':'text';body=bodyType==='json'?JSON.stringify(value,null,2):typeof value==='string'?value:JSON.stringify(value);}
     headers.push({key:'Content-Type',value:mime,enabled:true});
    }
   }
   const security=op.security??document.security;
   const docs=[op.description??'',security?.length?`认证要求：${JSON.stringify(security)}`:''].filter(Boolean).join('\n\n');
   requests.push({...blank(),collection,folder:String(op.tags?.[0]??''),name:String(op.summary??op.operationId??`${method} ${pathname}`),method,url,params,headers,bodyType,body,docs});
   if(requests.length>500)throw new Error('文档超过 500 个请求的导入限制。');
  }
 }
 if (!requests.length) throw new Error('OpenAPI 文档没有可导入的 HTTP 操作。');
 return migrate(requests);
}
export function exportOpenApi(doc: WorkspaceDocument): string {
 const paths: ObjectValue = Object.create(null); const servers = new Map<string,ObjectValue>();
 for (const r of doc.requests) {
  const c=doc.collections.find(c=>c.name===r.collection);const scopes=[...(c?[c]:[]),...(c?.folders.filter(f=>r.folder===f.name||r.folder.startsWith(f.name+'/'))??[])];
  if(['multipart','binary'].includes(r.bodyType))throw new Error('附件请求请使用 Duo SSH 格式导出请求结构。');
  if(r.preScript||r.postScript||r.tests||scopes.some(s=>s.preScript||s.postScript||s.tests))throw new Error('OpenAPI 无法表达执行脚本，请使用 Duo SSH 或 Postman 导出以保留脚本。');
  const match=r.url.match(/^(https?:\/\/[^/]+)(.*)$/);const base=match?.[1]??'{{baseUrl}}';const variables=Object.fromEntries([...base.matchAll(/\{\{([^{}]+)\}\}/g)].map(m=>[m[1],{default:c?.variables.find(p=>p.enabled&&p.key===m[1])?.value??''}]));
  servers.set(base,{url:base.replace(/\{\{([^{}]+)\}\}/g,'{$1}'),...(Object.keys(variables).length?{variables}:{})});
  const url=(match?.[2]??r.url.replace(/^\{\{baseUrl\}\}/,'')).split('?')[0]||'/';
  const path=url.replace(/\{\{([^{}]+)\}\}/g,'{$1}');
  const inheritedHeaders=new Map<string,Pair>();for(const p of [...scopes.flatMap(s=>s.headers),...r.headers])if(p.enabled)inheritedHeaders.set(p.key.toLowerCase(),p);
  const inline=r.url.includes('?')?[...new URLSearchParams(r.url.slice(r.url.indexOf('?')+1).split('#')[0])].map(([key,value])=>({key,value,enabled:true})):[];
  const parameters=[...[...inline,...r.params].filter(p=>p.enabled).map(p=>({name:p.key,in:'query',schema:{type:'string'},example:p.value})),...[...inheritedHeaders.values()].filter(p=>p.key.toLowerCase()!=='content-type').map(p=>({name:p.key,in:'header',schema:{type:'string'},example:p.value})),...[...path.matchAll(/\{([^{}]+)\}/g)].map(m=>({name:m[1],in:'path',required:true,schema:{type:'string'}}))];
  if (paths[path]?.[r.method.toLowerCase()])throw new Error('多个请求使用相同方法和路径，OpenAPI 无法无损表示，请分别导出 Collection。');
  if(new Set(parameters.map(p=>`${p.in}:${p.name}`)).size!==parameters.length)throw new Error('此请求有重复参数，当前 OpenAPI 转换无法无损表示，请用 Duo SSH 格式。');
  let requestBody: unknown;
  if(r.bodyType!=='none'){const mime=inheritedHeaders.get('content-type')?.value??(r.bodyType==='json'?'application/json':r.bodyType==='form'?'application/x-www-form-urlencoded':'text/plain');let sample:unknown=r.body;if(r.bodyType==='json')try{sample=JSON.parse(r.body);}catch{throw new Error('请先修正 JSON 请求体后导出 OpenAPI。');}requestBody={content:{[mime]:{example:sample}}};}
  paths[path]??={};paths[path][r.method.toLowerCase()]={summary:r.name,description:r.docs,tags:[r.collection,...(r.folder?[r.folder]:[])],parameters,...(requestBody?{requestBody}:{}),responses:{[r.expectedStatus||'default']:{description:'Response'}}};
 }
 return JSON.stringify({openapi:'3.0.3',info:{title:'Duo SSH API',version:'1.0.0'},servers:[...servers.values()],paths},null,2);
}
