export type RunRow={name:string;status:string;passed?:boolean;iteration?:number;checks?:{name:string;passed:boolean}[]};
export function parseRunData(text:string,name='data.json'):Record<string,unknown>[] {
 if(text.length>1024*1024)throw new Error('运行数据文件超过 1 MiB。');
 if(!text.trim())return [{}];
 text=text.replace(/^\uFEFF/,'');
 let data:unknown;
 if(name.toLowerCase().endsWith('.csv')){
  const records:string[][]=[];let row:string[]=[];let field='';let quoted=false;let closed=false;
  const push=()=>{row.push(field);field='';closed=false;};
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else if(quoted){quoted=false;closed=true;}else if(field===''&&!closed)quoted=true;else throw new Error('CSV 引号位置无效。');}else if(c===','&&!quoted)push();else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;const hadContent=closed||field!==''||row.length>0;push();if(hadContent)records.push(row);row=[];}else{if(closed)throw new Error('CSV 结束引号后必须是分隔符。');field+=c;}}
  if(quoted)throw new Error('CSV 引号未闭合。');if(field||row.length||closed){push();records.push(row);}
  const keys=records.shift();if(!keys?.length||keys.some(k=>!k)||new Set(keys).size!==keys.length)throw new Error('CSV 必须有不重复的字段名。');
  data=records.map(row=>{if(row.length!==keys.length)throw new Error('CSV 行的字段数量不一致。');return Object.fromEntries(keys.map((key,index)=>[key,row[index]]));});
 } else {data=JSON.parse(text);}
 if(!Array.isArray(data)||data.length>500||data.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw new Error('运行数据须为最多 500 行的对象数组。');
 return data.length?data:[{}];
}
const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]!));
export function runReport(rows:RunRow[],format:string){
 if(format==='json')return JSON.stringify({generatedAt:new Date().toISOString(),total:rows.length,passed:rows.filter(r=>r.passed).length,results:rows},null,2);
 if(format==='junit')return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Duo SSH API" tests="${rows.length}" failures="${rows.filter(r=>r.passed===false).length}" skipped="${rows.filter(r=>r.passed===undefined).length}">\n${rows.map(r=>`<testcase name="${escape(r.name)}" classname="iteration-${r.iteration??1}">${r.passed===false?`<failure message="${escape(r.status)}"/>`:r.passed===undefined?'<skipped/>':''}</testcase>`).join('\n')}\n</testsuite>`;
 return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Duo SSH API Report</title><style>body{font:14px system-ui;margin:40px;background:Canvas;color:CanvasText}table{border-collapse:collapse;width:100%}th,td{padding:12px;text-align:left;border-bottom:1px solid GrayText}h1{font-size:24px}</style><h1>Duo SSH API Report</h1><p>${rows.length} requests</p><table><thead><tr><th>Iteration</th><th>Request</th><th>Result</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r.iteration??1}</td><td>${escape(r.name)}</td><td>${escape(r.status)}</td></tr>`).join('')}</tbody></table></html>`;
}
