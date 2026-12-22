import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
const {values}=parseArgs({options:{port:{type:'string'},'mysql-port':{type:'string'},'mariadb-port':{type:'string'},ca:{type:'string'},scenario:{type:'string',default:'flow'}}});
const fail=message=>{process.stderr.write(message+'\n');process.exit(2);};
const validPort=value=>typeof value==='string'&&/^\d+$/.test(value)&&Number(value)>=1&&Number(value)<=65535;
if(!validPort(values.port))fail('请显式指定合成回环 PostgreSQL 端口：--port <1..65535>');
const scenes={flow:['synthetic_backpressure_cancel_fence_and_late_controls','synthetic_disappeared_consumer_has_bounded_wait'],preview:['synthetic_large_values_keep_bounded','synthetic_returning_finishes_all_writes'],cancel:['synthetic_cancel_transport_timeout']};
const catalogCases=[{filter:'models::database_catalog::tests',ignored:false},{filter:'database::catalog::',ignored:false},{filter:'database::manager::catalog::tests',ignored:false},{filter:'synthetic_network_catalogs',ignored:true}];
let cases;
const multi=values.scenario==='engines'||values.scenario==='catalog'||values.scenario==='grid';
if(multi){
 if(!validPort(values['mysql-port'])||!validPort(values['mariadb-port']))fail('engines / catalog / grid 需要显式合成回环端口：--mysql-port <1..65535> --mariadb-port <1..65535>');
 if(values.scenario==='engines'){
 try{if(!values.ca||!isAbsolute(values.ca)||!statSync(values.ca).isFile()||statSync(values.ca).size>1024*1024)fail('engines 需要本地合成公共 CA 文件：--ca <绝对路径，最多 1 MiB>');}catch{fail('无法读取合成公共 CA 文件。');}
 cases=[...catalogCases,{filter:'models::database::capability_contract_tests',ignored:false},{filter:'database::capabilities::tests',ignored:false},{filter:'database::manager::sqlite_tests',ignored:false},{filter:'synthetic_streaming_preserves_types_multisets',ignored:true},{filter:'synthetic_mysql_and_mariadb',ignored:true},{filter:'synthetic_mysql_mariadb_browse_keyset',ignored:true},{filter:'synthetic_postgres_connect_read_only_cancel',ignored:true},{filter:'synthetic_grid_network_bindings_and_atomic_conflicts',ignored:true}];
 }else if(values.scenario==='grid'){if(values.ca)fail('grid 不接受 CA 参数；该场景使用隔离回环数据库。');cases=[{filter:'database::manager::grid::tests',ignored:false},{filter:'synthetic_grid_network_bindings_and_atomic_conflicts',ignored:true}];
 }else{if(values.ca)fail('catalog 不接受未使用的 --ca 参数；该场景仅使用显式回环合成服务。');cases=catalogCases;}
}else{
 if(!Object.hasOwn(scenes,values.scenario))fail('scenario 支持 flow / preview / cancel / engines / catalog / grid');
 if(values['mysql-port']||values['mariadb-port']||values.ca)fail('扩展引擎参数仅用于 --scenario engines / catalog / grid。');
 cases=scenes[values.scenario].map(filter=>({filter,ignored:true}));
}
const env={...process.env,DSSH_DATABASE_TEST_PORT:values.port,...(multi?{DSSH_DATABASE_MYSQL_TEST_PORT:values['mysql-port'],DSSH_DATABASE_MARIADB_TEST_PORT:values['mariadb-port']}:{}),...(values.scenario==='engines'?{DSSH_DATABASE_MYSQL_TEST_CA:values.ca}:{})};
for(const {filter,ignored}of cases){
 const listing=spawnSync('cargo',['test','--offline',filter,'--',...(ignored?['--ignored']:[]),'--list'],{cwd:fileURLToPath(new URL('../src-tauri/',import.meta.url)),env,encoding:'utf8'});
 if(listing.error||listing.status!==0||!/: test\r?$/m.test(listing.stdout??''))fail(`没有可运行的测试：${filter}，请检查测试名称与编译结果。`);
 const args=['test','--offline',filter,'--',...(ignored?['--ignored']:[]),'--nocapture'];const started=performance.now();
 const result=spawnSync('cargo',args,{cwd:fileURLToPath(new URL('../src-tauri/',import.meta.url)),env,stdio:'inherit'});
 process.stdout.write(JSON.stringify({scenario:values.scenario,test:filter,elapsedMs:Math.round(performance.now()-started),exitCode:result.status??1})+'\n');
 if(result.error||result.status!==0)process.exit(result.status??1);
}
