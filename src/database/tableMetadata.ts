import type {DatabaseCatalogPage} from '../models/databaseCatalog.ts';

export async function loadTableColumns(read:(after:string|null)=>Promise<DatabaseCatalogPage>):Promise<DatabaseCatalogPage>{
 let first:DatabaseCatalogPage|null=null;
 let after:string|null=null;
 const seen=new Set<string>();
 const rows:DatabaseCatalogPage['rows']=[];
 for(let index=0;index<3;index++){
  const page=await read(after);
  if(first&&(page.cacheVersion!==first.cacheVersion||JSON.stringify(page.columns)!==JSON.stringify(first.columns)))throw new Error('表结构在读取期间发生变化，请刷新后重试。');
  first??=page;
  const available=512-rows.length;
  rows.push(...page.rows.slice(0,available));
  if(page.rows.length>available||rows.length===512&&page.next)return {...page,rows,status:'truncated',note:'表浏览最多显示 512 列，请在结构视图中查看其他列。'};
  if(!page.next)return {...page,rows};
  if(seen.has(page.next))throw new Error('列目录游标重复，请刷新后重试。');
  seen.add(page.next);after=page.next;
 }
 return {...first!,rows,status:'truncated',next:after,note:'列目录超过本次读取预算，请刷新后重试。'};
}
