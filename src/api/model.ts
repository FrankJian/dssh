export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type Pair = { key: string; value: string; enabled: boolean; description?:string; secret?:boolean };
export type Request = { id: string; collection: string; name: string; method: string; url: string; params: Pair[]; headers: Pair[]; body: string; bodyType: string; expectedStatus: string; contains: string; folder: string; preScript: string; postScript: string; tests: string; docs: string };
export type Response = { status: number; headers: [string,string][]; body: string; elapsedMs: number; size: number; bodyBase64?: string; isBinary?: boolean };
export const blank = (): Request => ({ id: crypto.randomUUID(), collection: '我的集合', name: '新请求', method: 'GET', url: '', params: [], headers: [], body: '', bodyType: 'none', expectedStatus: '', contains: '', folder:'', preScript:'', postScript:'', tests:'', docs:'' });
export function substitute(value: string, variables: Pair[]): string {
  return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, key: string) => {
    const pair = variables.find(p => p.enabled && p.key === key);
    if (!pair) throw new Error(`环境变量未定义：${key}`);
    return pair.value;
  });
}
export function prepare(request: Request, variables: Pair[], authorization = '') {
  const replace = (text: string) => substitute(text, variables);
  const url = new URL(replace(request.url));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入不含嵌入凭据的 HTTP(S) 地址。');
  request.params.filter(p => p.enabled && p.key).forEach(p => url.searchParams.append(replace(p.key), replace(p.value)));
  const headers: [string,string][] = request.headers.filter(p => p.enabled && p.key).map(p => [replace(p.key), replace(p.value)]);
  if (authorization) { if (headers.some(([key]) => key.toLowerCase() === 'authorization')) throw new Error('请只在认证或请求头中设置一次 Authorization。'); headers.push(['Authorization', replace(authorization)]); }
  let body = ['none','multipart','binary'].includes(request.bodyType) ? '' : replace(request.body);
  if (request.bodyType === 'json') { JSON.parse(body); }
  if (request.bodyType === 'form') { body = new URLSearchParams(body).toString(); }
  const mime = { json: 'application/json', text: 'text/plain', form: 'application/x-www-form-urlencoded' }[request.bodyType];
  if (mime && !headers.some(([key]) => key.toLowerCase() === 'content-type')) headers.push(['Content-Type', mime]);
  return { method: request.method, url: url.toString(), headers, body };
}
export function assertions(request: Request, response: Response) {
  return [ ...(request.expectedStatus ? [{ name: `状态码 = ${request.expectedStatus}`, passed: response.status === Number(request.expectedStatus) }] : []), ...(request.contains ? [{ name: '正文包含预期文本', passed: response.body.includes(request.contains) }] : []) ];
}
export function parseCollection(text: string): Request[] {
  if (text.length > 5 * 1024 * 1024) throw new Error('集合文件超过 5 MiB。');
  const data = JSON.parse(text);
  if (data.version !== 1 || !Array.isArray(data.requests) || data.requests.length > 500) throw new Error('请选择 Duo SSH v1 集合 JSON。');
  return data.requests.map((r: Request) => {
    const strings = ['collection','name','method','url','body','bodyType','expectedStatus','contains'] as const;
    if (!r || strings.some(k => typeof r[k] !== 'string') || !METHODS.includes(r.method as typeof METHODS[number]) || !['none','json','text','form','multipart','binary'].includes(r.bodyType)) throw new Error('集合中存在无效请求。');
    for (const rows of [r.params, r.headers]) if (!Array.isArray(rows) || rows.length > 200 || rows.some(p => !p || typeof p.key !== 'string' || typeof p.value !== 'string' || typeof p.enabled !== 'boolean' || (p.description !== undefined && typeof p.description !== 'string'))) throw new Error('参数或请求头格式无效。');
    const extras = Object.fromEntries(['folder','preScript','postScript','tests','docs'].map(k=>[k, typeof r[k as keyof Request]==='string'?r[k as keyof Request]:'']));
    return { ...blank(), ...extras, ...Object.fromEntries(strings.map(k => [k,r[k]])), params: r.params.map(({key,value,enabled,description})=>({key,value,enabled,...(description===undefined?{}:{description})})), headers: r.headers.map(({key,value,enabled,description})=>({key,value,enabled,...(description===undefined?{}:{description})})) } as Request;
  });
}
export const serialize = (requests: Request[]) => JSON.stringify({ version: 1, requests: requests.map(({id: _id, ...r}) => r) }, null, 2);
