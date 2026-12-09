import assert from 'node:assert/strict';
import test from 'node:test';
import {appWebviewHelpers,attributeWebviewHelpers,parseLinuxProcStat,parseMacAppRegistry,parseMacAppRegistryPaths,performancePayload,performanceWorkloads,sampleProcessTree,summarizeSamples,webviewHelpers,workloadPayload} from './database-performance.mjs';

test('performance fixture generates bounded seeded payloads without SQL or secrets',()=>{
 const first=performancePayload({rows:24,columns:100});
 const second=performancePayload({rows:24,columns:100});
 assert.deepEqual(first,second);
 assert.equal(first.rows,24);
 assert.equal(first.columns,100);
 assert.equal(first.seed,0x44535348);
 assert.ok(first.bytes>0);
 assert.throws(()=>performancePayload({rows:0}),/范围无效/);
 assert.throws(()=>performancePayload({rows:2_000_001}),/范围无效/);
});

test('process tree sampling includes descendants and never leaks sample text',async()=>{
 const table=new Map([[100,{ppid:1,rss:1024}],[101,{ppid:100,rss:2048}],[102,{ppid:101,rss:4096}],[900,{ppid:1,rss:8192}]]);
 let reads=0;
 const result=await sampleProcessTree({pid:100,intervalMs:50,samples:2,read:()=>{reads++;return table;}});
 assert.equal(reads,2);
 assert.equal(result.samples.length,2);
 assert.equal(result.samples[0].pids,3);
 assert.equal(result.samples[0].rss,7168);
});

test('Linux proc parsing keeps bounded RSS accounting and rejects malformed rows',()=>{
 const rows=parseLinuxProcStat('100 (db worker) S 1 100 100 0 -1 4194560 1 0 0 0 1 2 0 0 20 0 1 0 10 1000 128\nbad\n');
 assert.deepEqual(rows.get(100),{ppid:1,rss:128*4096});
 assert.equal(rows.size,1);
});

test('invalid sampler parameters are rejected before any read',()=>{
 assert.throws(()=>sampleProcessTree({pid:0}),/参数无效/);
 assert.throws(()=>sampleProcessTree({pid:12,intervalMs:1}),/参数无效/);
});

test('design workloads cover million-row, wide, large-value, multi-result and large-directory cases',()=>{
 const workloads=performanceWorkloads();
 assert.deepEqual(workloads.map(item=>item.name),['standard','wide','large-value','multi-result','large-directory']);
 assert.ok(workloads.find(item=>item.name==='standard').rows>=1_000_000);
 assert.ok(workloads.find(item=>item.name==='wide').columns>=100);
 assert.ok(workloads.find(item=>item.name==='large-value').valueBytes>=1024*1024);
 assert.ok(workloads.find(item=>item.name==='multi-result').resultSets>=2);
 assert.ok(workloads.find(item=>item.name==='large-directory').directoryObjects>=2_000);
});

test('WebView helpers are admitted only for the app bundle and sampled with the tree',async()=>{
 const table=new Map([
  [100,{ppid:1,rss:1024,command:'/Applications/Duo SSH.app/Contents/MacOS/duo-ssh'}],
  [200,{ppid:1,rss:2048,command:'/System/WebKit.framework/WebContent /Applications/Duo SSH.app/'}],
  [300,{ppid:1,rss:4096,command:'/Applications/Safari.app/Contents/MacOS/Safari WebContent'}],
  [400,{ppid:1,rss:8192,command:'/Applications/Duo SSH.app/Contents/Frameworks/Networking'}],
 ]);
 assert.deepEqual(webviewHelpers(table).sort((a,b)=>a-b),[200,400]);
 const result=await sampleProcessTree({pid:100,intervalMs:50,samples:1,read:()=>table});
 assert.equal(result.samples[0].pids,3);
 assert.equal(result.samples[0].rss,1024+2048+8192);
});

test('macOS app registry attributes WebKit helpers to the owning app only',async()=>{
 const registry=parseMacAppRegistry([
  '1) "dssh" ASN:0x0-0x1: ',
  '    bundle path="/Applications/Duo SSH.app/Contents/MacOS/duo-ssh"',
  '    pid = 100 token=[sess=1 pid=100] type="Foreground"',
  '2) "dssh Web Content" ASN:0x0-0x2: ',
  '    bundle path=[ NULL ] ',
  '    pid = 200 token=[sess=1 pid=200] type="UIElement"',
  '3) "dssh Networking" ASN:0x0-0x3: ',
  '    pid = 300 token=[sess=1 pid=300] type="UIElement"',
  '4) "Safari Web Content" ASN:0x0-0x4: ',
  '    pid = 400 token=[sess=1 pid=400] type="UIElement"',
  '5) "AutoFill (dssh)" ASN:0x0-0x5: ',
  '    pid = 500 token=[sess=1 pid=500] type="BackgroundOnly"',
 ].join('\n'));
 assert.deepEqual(appWebviewHelpers(registry,'dssh').sort((a,b)=>a-b),[200,300,500]);
 assert.deepEqual(appWebviewHelpers(registry,'Duo SSH').sort((a,b)=>a-b),[]);
 assert.deepEqual(appWebviewHelpers(registry,null),[]);
 const table=new Map([
  [100,{ppid:1,rss:1024,command:'/Applications/Duo SSH.app/Contents/MacOS/duo-ssh'}],
  [101,{ppid:100,rss:2048,command:'helper'}],
  [200,{ppid:1,rss:4096,command:'/System/WebKit.framework/WebContent'}],
  [300,{ppid:1,rss:8192,command:'/System/WebKit.framework/Networking'}],
  [400,{ppid:1,rss:16384,command:'/System/WebKit.framework/WebContent'}],
 ]);
 const result=await sampleProcessTree({pid:100,intervalMs:50,samples:1,read:()=>table,readHelpers:(_,pid)=>appWebviewHelpers(registry,pid===100?'dssh':null)});
 assert.equal(result.samples[0].pids,4);
 assert.equal(result.samples[0].rss,1024+2048+4096+8192);
});

test('helper attribution ignores duplicate app instances and keeps only the root instance helpers',()=>{
 const registry=new Map([
  [100,'dssh'],[200,'dssh Web Content'],[300,'dssh Networking'],[500,'AutoFill (dssh)'],
  [1000,'dssh'],[1200,'dssh Web Content'],[1300,'dssh Networking'],[1500,'AutoFill (dssh)'],
 ]);
 const table=new Map([
  [100,{ppid:1,rss:1024,start:1_000}],
  [200,{ppid:1,rss:2048,start:1_001}],
  [300,{ppid:1,rss:4096,start:1_001}],
  [500,{ppid:1,rss:8192,start:1_001}],
  [1000,{ppid:1,rss:16384,start:2_000}],
  [1200,{ppid:1,rss:32768,start:2_001}],
  [1300,{ppid:1,rss:65536,start:2_001}],
  [1500,{ppid:1,rss:131072,start:2_001}],
 ]);
 assert.deepEqual(attributeWebviewHelpers(registry,table,1000).sort((a,b)=>a-b),[1200,1300,1500]);
 assert.deepEqual(attributeWebviewHelpers(registry,table,100).sort((a,b)=>a-b),[200,300,500]);
 const noStart=new Map([[200,{ppid:1,rss:1}],[1200,{ppid:1,rss:1}]]);
 assert.deepEqual(attributeWebviewHelpers(registry,noStart,100),[]);
});

test('registry paths keep installed, debug and release copies of the same app apart',()=>{
 const text=[
  '90) "Duo SSH" ASN:0x0-1: ',
  '    bundle path="/Applications/dssh.app"',
  '    executable path="/Applications/dssh.app/Contents/MacOS/dssh"',
  '    pid = 100 token=[sess=1 pid=100]',
  '91) "Duo SSH Web Content" ASN:0x0-2: ',
  '    bundle path=[ NULL ] ',
  '    pid = 200 token=[sess=1 pid=200]',
  '92) "Duo SSH" ASN:0x0-3: (in front) ',
  '    bundle path="/Users/dev/target/release/dssh"',
  '    executable path="/Users/dev/target/release/dssh"',
  '    pid = 1000 token=[sess=1 pid=1000]',
  '93) "Duo SSH Web Content" ASN:0x0-4: ',
  '    bundle path=[ NULL ] ',
  '    pid = 1200 token=[sess=1 pid=1200]',
 ].join('\n');
 const registry=parseMacAppRegistry(text);
 const paths=parseMacAppRegistryPaths(text);
 assert.equal(paths.get(100),'/Applications/dssh.app');
 assert.equal(paths.get(1000),'/Users/dev/target/release/dssh');
 const table=new Map([
  [100,{rss:1,start:1_000}],[200,{rss:2,start:1_001}],
  [1000,{rss:4,start:2_000}],[1200,{rss:8,start:2_001}],
 ]);
 assert.deepEqual(attributeWebviewHelpers(registry,table,1000,120_000,paths),[1200]);
 assert.deepEqual(attributeWebviewHelpers(registry,table,100,120_000,paths),[200]);
});

test('million-row and hundred-column workloads are generated in full without retaining rows',()=>{
 const standard=performancePayload({rows:1_000_000,columns:12});
 const wide=performancePayload({rows:1_000_000,columns:100});
 assert.equal(standard.rows,1_000_000);
 assert.equal(standard.columns,12);
 assert.equal(wide.rows,1_000_000);
 assert.equal(wide.columns,100);
 assert.ok(wide.bytes>standard.bytes);
});

test('sampled RSS summaries report median and peak without retaining rows',()=>{
 const summary=summarizeSamples([{rss:300},{rss:100},{rss:200},{rss:400}]);
 assert.deepEqual(summary,{count:4,medianRss:250,peakRss:400,minRss:100});
 const odd=summarizeSamples([{rss:10},{rss:30},{rss:20}]);
 assert.equal(odd.medianRss,20);
 assert.equal(odd.peakRss,30);
 assert.throws(()=>summarizeSamples([]),/没有可汇总/);
});

test('each declared workload can be materialized deterministically',()=>{
 const largeValue=workloadPayload('large-value');
 assert.equal(largeValue.rows,64);
 assert.equal(largeValue.columns,12);
 assert.deepEqual(workloadPayload('large-value'),largeValue);
 const multi=workloadPayload('multi-result');
 assert.equal(multi.resultSets,8);
 assert.equal(multi.rows,80_000);
 const directory=workloadPayload('large-directory');
 assert.equal(directory.objects,2_500);
 assert.ok(directory.bytes>2_500*10);
 assert.deepEqual(workloadPayload('standard'),workloadPayload('standard'));
 assert.throws(()=>workloadPayload('unknown'),/未知/);
 assert.throws(()=>workloadPayload('large-value',{valueBytes:65*1024*1024}),/范围无效/);
 assert.throws(()=>workloadPayload('large-directory',{directoryObjects:0}),/范围无效/);
});
