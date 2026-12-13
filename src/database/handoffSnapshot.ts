import {DatabaseResultStore,type ResultSnapshot} from './resultStore.ts';
export interface DatabasePaneSnapshot {
 version:1;
 sql:string;
 submittedSql:string|null;
 results:ResultSnapshot;
 layout:{ratio:number;setId:string;resultView:'results'|'messages';line:number;column:number;scrollTop:number;scrollLeft:number};
}
const bytes=(value:string)=>new TextEncoder().encode(value).byteLength;
/** A bounded in-memory envelope, never saved in native workspace descriptors. */
export function parseDatabasePaneSnapshot(text:string):DatabasePaneSnapshot {
 try{return parse(text);}catch{throw new Error('数据库移窗快照无效或超过容量上限，原标签保留。');}
}
function parse(text:string):DatabasePaneSnapshot {
 if(typeof text!=='string'||bytes(text)>6*1024*1024)throw new Error('数据库移窗快照超过容量上限。');
 const value=JSON.parse(text) as DatabasePaneSnapshot;
 if(value.version!==1||typeof value.sql!=='string'||bytes(value.sql)>2*1024*1024||!(value.submittedSql===null||typeof value.submittedSql==='string'&&bytes(value.submittedSql)<=2*1024*1024))throw new Error('数据库移窗草稿无效。');
 const layout=value.layout;
 if(!layout||!Number.isFinite(layout.ratio)||layout.ratio<.2||layout.ratio>.75||typeof layout.setId!=='string'||layout.setId.length>256||!['results','messages'].includes(layout.resultView)||![layout.line,layout.column].every(n=>Number.isSafeInteger(n)&&n>=1)||![layout.scrollTop,layout.scrollLeft].every(n=>Number.isFinite(n)&&n>=0))throw new Error('数据库移窗布局无效。');
 const probe=new DatabaseResultStore();try{probe.restore(value.results,value.submittedSql);}finally{probe.dispose();}
 return value;
}
