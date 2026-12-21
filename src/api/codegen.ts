import type { WireRequest } from './scripts';
export const CODE_TARGETS = [{value:'curl',label:'Shell · curl'},{value:'python',label:'Python · requests'},{value:'fetch',label:'JavaScript · fetch'},{value:'node',label:'Node.js · fetch'},{value:'go',label:'Go · net/http'},{value:'http',label:'HTTP · Raw'}];
const quote=(s:string)=>"'"+s.split("'").join("'\\''")+"'";
const js=(s:unknown)=>JSON.stringify(s,null,2);
export function generateCode(r:WireRequest,target:string){
 if(target==='curl')return ['curl', '-X '+quote(r.method),quote(r.url),...r.headers.map(([k,v])=>'-H '+quote(`${k}: ${v}`)),...(r.body?['--data-raw '+quote(r.body)]:[])].join(' \\\n  ');
 if(target==='python')return `import requests\n\nresponse = requests.request(\n    ${js(r.method)},\n    ${js(r.url)},\n    headers=${js(Object.fromEntries(r.headers))},\n    data=${js(r.body)}.encode("utf-8"),\n    timeout=30,\n    allow_redirects=False,\n)\nprint(response.status_code)\nprint(response.text)\n`;
 if(target==='fetch'||target==='node')return `const response = await fetch(${js(r.url)}, ${js({method:r.method,headers:r.headers,...(r.body?{body:r.body}:{}),redirect:'manual'})});\nconsole.log(response.status);\nconsole.log(await response.text());`;
 if(target==='go')return `package main\n\nimport ("fmt"; "io"; "net/http"; "strings"; "time")\n\nfunc main() {\n  req, err := http.NewRequest(${js(r.method)}, ${js(r.url)}, strings.NewReader(${js(r.body)}))\n  if err != nil { panic(err) }\n${r.headers.map(([k,v])=>`  req.Header.Add(${js(k)}, ${js(v)})`).join('\n')}\n  client := &http.Client{Timeout: 30*time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {return http.ErrUseLastResponse}}\n  res, err := client.Do(req)\n  if err != nil { panic(err) }; defer res.Body.Close()\n  body, err := io.ReadAll(res.Body); if err != nil { panic(err) }\n  fmt.Println(res.Status); fmt.Println(string(body))\n}`;
 const url=new URL(r.url);return `${r.method} ${url.pathname}${url.search} HTTP/1.1\nHost: ${url.host}\n${r.headers.map(([k,v])=>`${k}: ${v}`).join('\n')}\n\n${r.body}`;
}
export function queryJson(text:string,path:string){
 let value:unknown;
 try{value=JSON.parse(text);}catch{throw new Error('响应正文不是有效 JSON，无法查询路径。');}
 const query=path.trim();
 if(!query||query==='$')return JSON.stringify(value,null,2);
 let remaining=query.replace(/^\$(?=\.|\[|$)/,'');
 if(!remaining.startsWith('.')&&!remaining.startsWith('['))remaining='.'+remaining;
 const parts:string[]=[];
 while(remaining){
  const match=/^(?:\.\s*([^.[\]\s]+)|\[\s*(?:(\d+)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))\s*\])/.exec(remaining);
  if(!match)throw new Error(`路径格式无效：${query}`);
  const quoted=match[3];
  parts.push(match[1]??match[2]??(quoted.startsWith('"')?JSON.parse(quoted):quoted.slice(1,-1).replace(/\\(['\\])/g,'$1')));
  remaining=remaining.slice(match[0].length).trimStart();
 }
 for(const part of parts){
  if(value===null||typeof value!=='object'||!Object.prototype.hasOwnProperty.call(value,part))throw new Error(`路径不存在：${query}`);
  value=(value as Record<string,unknown>)[part];
 }
 return JSON.stringify(value,null,2);
}
