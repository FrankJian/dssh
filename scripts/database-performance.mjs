// Synthetic database workload generator and bounded process-tree sampler.
// It never connects to a database by itself and never records SQL or secrets.
import {execFileSync,spawn} from 'node:child_process';
import {readdirSync,readFileSync} from 'node:fs';
import {fixtureRows,fixtureSeed,serverMatrix} from './database-fixtures.mjs';

export function performancePayload({rows=1_000_000,columns=12}={}){
 if(rows<1||rows>2_000_000||columns<2||columns>256)throw new Error('性能夹具范围无效。');
 let peak=0,count=0,bytes=0;
 for(const row of fixtureRows({rows,columns})){
  count++;bytes+=row.reduce((sum,value)=>sum+(value?.length??0),0);
  peak=Math.max(peak,row.length);
 }
 return {seed:fixtureSeed,engines:serverMatrix.map(item=>item.engine),rows:count,columns:peak,bytes};
}

/**
 * The extra design workloads are generated in one fixed-seed shape so a
 * measurement run can identify its dataset without persisting any values.
 */
export function performanceWorkloads(){
 return [
  {name:"standard",rows:1_000_000,columns:12,valueBytes:0,resultSets:1},
  {name:"wide",rows:1_000_000,columns:100,valueBytes:0,resultSets:1},
  {name:"large-value",rows:64,columns:12,valueBytes:1024*1024,resultSets:1},
  {name:"multi-result",rows:10_000,columns:12,valueBytes:0,resultSets:8},
  {name:"large-directory",rows:0,columns:0,valueBytes:0,directoryObjects:2_500},
 ];
}

const WORKLOAD_SHAPES={
 standard:{rows:1_000_000,columns:12,valueBytes:0,resultSets:1,directoryObjects:0},
 wide:{rows:1_000_000,columns:100,valueBytes:0,resultSets:1,directoryObjects:0},
 'large-value':{rows:64,columns:12,valueBytes:1024*1024,resultSets:1,directoryObjects:0},
 'multi-result':{rows:10_000,columns:12,valueBytes:0,resultSets:8,directoryObjects:0},
 'large-directory':{rows:0,columns:0,valueBytes:0,resultSets:1,directoryObjects:2_500},
};

/**
 * Builds one worst-case row for the value/width budget, or a deterministic
 * directory of synthetic object names. Callers may count the shape by reading
 * lengths only; nothing here touches disk or a database.
 */
export function workloadPayload(name,overrides={}){
 const shape=WORKLOAD_SHAPES[name];
 if(!shape)throw new Error(`未知的数据库性能负载：${name}。`);
 const config={...shape,...overrides};
 if(name==='large-value'){
  if(config.rows<1||config.rows>10_000||config.columns<2||config.columns>256)throw new Error('性能夹具范围无效。');
  if(config.valueBytes<0||config.valueBytes>64*1024*1024)throw new Error('性能夹具范围无效。');
  const prefix=fixtureSeed.toString(16);
  let bytes=0;
  for(let row=0;row<config.rows;row++)bytes+=Math.max(0,config.valueBytes-(prefix.length+10))*config.columns;
  return {name,shape:config,rows:config.rows,columns:config.columns,bytes,truncated:false};
 }
 if(name==='multi-result'){
  if(config.resultSets<1||config.resultSets>64)throw new Error('性能夹具范围无效。');
  const per=performancePayload({rows:config.rows,columns:config.columns});
  return {name,shape:config,rows:config.rows*config.resultSets,resultSets:config.resultSets,bytes:per.bytes*config.resultSets};
 }
 if(name==='large-directory'){
  if(config.directoryObjects<1||config.directoryObjects>20_000)throw new Error('性能夹具范围无效。');
  let bytes=0;
  for(let index=0;index<config.directoryObjects;index++)bytes+=`dssh_${index.toString(16).padStart(6,'0')}`.length;
  return {name,shape:config,objects:config.directoryObjects,bytes};
 }
 if(name==='standard'||name==='wide')return {name,shape:config,...performancePayload({rows:config.rows,columns:config.columns})};
 throw new Error(`未知的数据库性能负载：${name}。`);
}

/**
 * macOS WKWebView runs WebContent/Networking/GPU helpers outside the app's
 * process tree. Admit only helpers owned by the same app bundle or identified
 * by Tauri's webview marker; never sweep unrelated Safari/Chrome processes.
 */
export function webviewHelpers(table,product="/Duo SSH.app/"){
 const found=new Set();
 for(const [pid,value] of table){
  const command=value.command??"";
  if(command.includes(product)&&/(WebContent|Networking|GPU Process|WebKit)/i.test(command))found.add(pid);
 }
 return [...found];
}

/**
 * macOS WebKit helpers are separate launchd XPC processes. Their `ps` command
 * is the system WebKit binary, so the bundle path cannot identify the owner.
 * The app registry labels them "<app name> Web Content", "<app name>
 * Networking", "<app name> Graphics and Media" and "<app name> AutoFill".
 * Match only those helper labels for the sampled root's own name; never sweep
 * helpers belonging to another app.
 */
export function parseMacAppRegistry(text){
 const helpers=new Map();
 let entryName=null;
 for(const line of text.split('\n')){
  const entry=line.match(/^\s*\d+\)\s+"([^"]+)"/);
  if(entry){entryName=entry[1];continue;}
  const pid=line.match(/^\s+pid\s*=\s*(\d+)/);
  if(pid&&entryName!==null){
   helpers.set(Number(pid[1]),entryName);
   entryName=null;
  }
 }
 return helpers;
}

/**
 * The registry lists each entry's executable/bundle path before its pid.
 * Return the paths so duplicate names (debug/release/installed copies) can be
 * separated by the exact binary under test.
 */
export function parseMacAppRegistryPaths(text){
 const paths=new Map();
 let name=null,bundle=null;
 for(const line of text.split('\n')){
  const entry=line.match(/^\s*\d+\)\s+"([^"]+)"/);
  if(entry){name=entry[1];bundle=null;continue;}
  if(name===null)continue;
  const path=line.match(/^\s+bundle path="([^"]+)"/);
  if(path&&bundle===null)bundle=path[1];
  const pid=line.match(/^\s+pid\s*=\s*(\d+)/);
  if(pid){if(bundle)paths.set(Number(pid[1]),bundle);name=null;bundle=null;}
 }
 return paths;
}

export function appWebviewHelpers(registry,appName){
 const found=new Set();
 if(!appName)return [];
 const escaped=appName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const label=new RegExp(`^(?:${escaped} (?:Web Content|Networking|Graphics and Media)|AutoFill \\(${escaped}\\))$`);
 for(const [pid,name] of registry)if(label.test(name))found.add(pid);
 return [...found];
}

/** Map each WebKit helper entry to the app label it belongs to. */
export function macHelperOwners(registry){
 const owners=new Map();
 for(const [pid,name] of registry){
  const match=name.match(/^(.+) (?:Web Content|Networking|Graphics and Media)$/)??name.match(/^AutoFill \((.+)\)$/);
  if(match)owners.set(pid,match[1]);
 }
 return owners;
}

/**
 * Multiple instances of the same app (for example a debug and a release
 * build) produce identically labelled helpers. WebKit starts a helper within
 * a second of its app, and the registry has no parent link, so assign each
 * helper to the latest same-named app instance that started before it.
 */
export function attributeWebviewHelpers(registry,table,rootPid,maxLagMs=120_000,paths=new Map()){
 const appName=registry.get(rootPid);
 if(!appName)return [];
 const start=pid=>table.get(pid)?.start;
 const rootStart=start(rootPid);
 const rootPath=paths.get(rootPid);
 const sameApp=([pid,name])=>name===appName&&Number.isFinite(start(pid))
  &&(!rootPath||!paths.has(pid)||paths.get(pid)===rootPath);
 const candidates=[...registry].filter(sameApp);
 const allInstances=[...registry].filter(([pid,name])=>name===appName&&Number.isFinite(start(pid)));
 const helpers=[];
 const owners=macHelperOwners(registry);
 for(const helperPid of appWebviewHelpers(registry,appName)){
  if(owners.get(helperPid)!==appName)continue;
  const helperStart=start(helperPid);
  if(!Number.isFinite(helperStart))continue;
  // With duplicate app copies (installed + dev) the labels are identical and
  // WebKit exposes no parent PID. The nearest preceding app start is the only
  // reliable owner. When paths are available the owner must also match.
  let nearest=null,nearestStart=-Infinity;
  for(const [candidatePid] of allInstances){
   const candidateStart=start(candidatePid);
   if(candidateStart<=helperStart&&candidateStart>nearestStart){nearest=candidatePid;nearestStart=candidateStart;}
  }
  if(nearest!==rootPid)continue;
  if(rootPath&&paths.has(rootPid)&&candidates.length===0)continue;
  if(Number.isFinite(rootStart)&&helperStart-rootStart<=maxLagMs)helpers.push(helperPid);
 }
 return helpers;
}

/**
 * Samples the target, all descendants, and out-of-tree WebView helpers owned
 * by the same app. On macOS helpers are attributed through the app registry;
 * `readHelpers` injects that list for tests. A helper listed by the registry
 * but missing from the process table is ignored rather than counted as zero.
 */
export function sampleProcessTree({pid,intervalMs=250,samples=300,read,helperProduct="/Duo SSH.app/",readHelpers}={}){
 if(!Number.isInteger(pid)||pid<1||intervalMs<50||samples<1||samples>10_000)throw new Error('采样参数无效。');
 const readStat=read??defaultStat;
 const registryCache=createRegistryCache(readHelpers,pid);
 const roots=new Map();
 let timer=null;
 let done=false;
 return new Promise((resolve,reject)=>{
  const take=()=>{
   try{
    const table=readStat();
    let helpers=[];
    try{helpers=registryCache.helpers(table,pid);}catch{/* registry is optional */}
    const tree=[...new Set([...descendants(table,pid),...webviewHelpers(table,helperProduct),...helpers])].filter(id=>table.has(id));
    let rss=0;
    for(const id of tree)rss+=table.get(id)?.rss??0;
    roots.set(Date.now(),{pids:tree.length,rss});
    if(!done&&(roots.size>=samples||table.size===0))finish();
   }catch(error){finish(error);}
  };
  const finish=(error)=>{
   if(done)return;done=true;if(timer)clearInterval(timer);
   if(error)reject(error);
   else resolve({samples:[...roots].map(([time,value])=>({time,...value})),pid});
  };
  timer=setInterval(take,intervalMs);
 });
}

function createRegistryCache(readHelpers,rootPid){
 if(readHelpers)return {helpers:(table,pid)=>readHelpers(table,pid)};
 let at=0,registry=new Map(),paths=new Map();
 const refresh=()=>{
  if(process.platform!=='darwin')return;
  const now=Date.now();
  if(now-at<10_000)return;
  at=now;
  try{
   const text=defaultAppRegistryText();
   registry=parseMacAppRegistry(text);
   paths=parseMacAppRegistryPaths(text);
  }catch{/* registry is optional */}
 };
 return {helpers:(table,pid)=>{
  refresh();
  if(registry.get(rootPid))return attributeWebviewHelpers(registry,table,rootPid,120_000,paths);
  return appWebviewHelpers(registry,appNameFromCommand(table,rootPid));
 }};
}

function appNameFromCommand(table,pid){
 const command=table.get(pid)?.command??"";
 return command.split(/\s+/)[0]?.match(/\/([^/\\]+)$/)?.[1]??null;
}

export function parseLinuxProcStat(text){
 const rows=new Map();
 for(const line of text.split('\n')){
  const close=line.lastIndexOf(')');
  if(close<0)continue;
  const pid=Number(line.slice(0,line.indexOf(' ')));
  const fields=line.slice(close+1).trim().split(/\s+/);
  if(!Number.isInteger(pid)||pid<1||fields.length<22)continue;
  const ppid=Number(fields[1]),rss=Number(fields[21]);
  if(Number.isFinite(ppid)&&Number.isFinite(rss))rows.set(pid,{ppid,rss:rss*4096});
 }
 return rows;
}

/** Median and peak of sampled process-tree RSS values. */
export function summarizeSamples(samples){
 if(!Array.isArray(samples)||samples.length===0)throw new Error('没有可汇总的采样。');
 const rss=samples.map(sample=>sample.rss).filter(Number.isFinite).sort((a,b)=>a-b);
 if(rss.length===0)throw new Error('没有可汇总的采样。');
 const middle=Math.floor(rss.length/2);
 const median=rss.length%2?rss[middle]:(rss[middle-1]+rss[middle])/2;
 return {count:samples.length,medianRss:median,peakRss:rss[rss.length-1],minRss:rss[0]};
}

function descendants(table,root){
 const found=new Set([root]);
 for(let pass=0;pass<8;pass++){
  let changed=false;
  for(const [pid,value] of table){
   if(!found.has(pid)&&found.has(value.ppid)){found.add(pid);changed=true;}
  }
  if(!changed)break;
 }
 return [...found].filter(pid=>table.has(pid));
}

function defaultStat(){
 if(process.platform==='linux'){
  const rows=new Map();
  for(const entry of readdirSync('/proc',{withFileTypes:true})){
   if(!entry.isDirectory()||!/^\d+$/.test(entry.name))continue;
   try{
    const line=readFileSync(`/proc/${entry.name}/stat`,'utf8');
    const parsed=parseLinuxProcStat(line).get(Number(entry.name));
    if(parsed){
     try{parsed.command=readFileSync(`/proc/${entry.name}/cmdline`,'utf8').replaceAll('\0',' ');}catch{/* process exited */}
     rows.set(Number(entry.name),parsed);
    }
   }catch{/* A process may exit between readdir and read. */}
  }
  return rows;
 }
  try{
   const output=process.platform==='darwin'
    ? execFileSync('ps',['-axo','pid=,ppid=,rss=,lstart=,command='],{encoding:'utf8'})
    : execFileSync('ps',['-axo','pid=,ppid=,rss=,command='],{encoding:'utf8'});
  const rows=new Map();
  for(const line of output.split('\n')){
    if(process.platform==='darwin'){
     const match=line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/);
     if(match)rows.set(Number(match[1]),{ppid:Number(match[2]),rss:Number(match[3])*1024,start:Date.parse(match[4]),command:match[5]});
    }else{
     const match=line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/);
     if(match)rows.set(Number(match[1]),{ppid:Number(match[2]),rss:Number(match[3])*1024,command:match[4]});
    }
  }
  return rows;
 }catch{return new Map();}
}

function defaultAppRegistryText(){
 if(process.platform!=='darwin')return "";
 try{return execFileSync('lsappinfo',['list'],{encoding:'utf8'});}
 catch{return "";}
}

if(process.argv[1]?.endsWith('database-performance.mjs')){
 const command=process.argv[2];
 try{
  if(command==='fixture'){
   const rows=Number(process.argv[3]??1_000_000),columns=Number(process.argv[4]??12);
   process.stdout.write(JSON.stringify(performancePayload({rows,columns}))+'\n');
  }else if(command==='sample'){
   const child=process.argv[3];
   if(!child)throw new Error('sample 需要目标进程命令。');
   const target=spawn(child,process.argv.slice(4),{stdio:'inherit'});
   const summary=await sampleProcessTree({pid:target.pid});
   const exit=await new Promise((resolve,reject)=>{target.once('exit',(code,signal)=>resolve(code??-1));target.once('error',reject);});
   process.stdout.write(JSON.stringify({exit,samples:summary.samples.slice(-1)})+'\n');
  }else if(command==='attach'){
   const pid=Number(process.argv[3]);
   const seconds=Number(process.argv[4]??60);
   if(!Number.isInteger(pid)||pid<1)throw new Error('attach 需要运行中进程的 PID。');
   if(!Number.isFinite(seconds)||seconds<1||seconds>3600)throw new Error('attach 时长必须在 1–3600 秒之间。');
   const intervalMs=500;
   const summary=await sampleProcessTree({pid,intervalMs,samples:Math.ceil(seconds*1000/intervalMs)});
   const samples=summary.samples;
   process.stdout.write(JSON.stringify({
    pid,
    seconds,
    ...summarizeSamples(samples),
    pids:samples[samples.length-1]?.pids??0,
   })+'\n');
  }else if(command==='workloads'){
   process.stdout.write(JSON.stringify(performanceWorkloads())+'\n');
  }else if(command==='workload'){
   const name=process.argv[3];
   if(!name)throw new Error('workload 需要负载名称。');
   process.stdout.write(JSON.stringify(workloadPayload(name))+'\n');
  }else throw new Error('用法：fixture <rows> <columns> | workloads | workload <name> | sample <command> [args...] | attach <pid> <seconds>');
 }catch(error){process.stderr.write(`${error instanceof Error?error.message:'数据库性能工具失败。'}\n`);process.exit(2);}
}
