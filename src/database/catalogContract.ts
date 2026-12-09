import type {DatabaseCatalogPage,DatabaseCatalogCell} from '../models/databaseCatalog.ts';
const object=(value:unknown,keys:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&Object.keys(value).every(key=>keys.includes(key));
const text=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length<=max&&new TextEncoder().encode(value).byteLength<=max;
const nullable=(value:unknown,max:number)=>value===null||text(value,max);
const cell=(value:unknown):value is DatabaseCatalogCell=>object(value,['text','truncated'])&&nullable(value.text,4096)&&typeof value.truncated==='boolean';
export function parseDatabaseCatalogPage(value:unknown):DatabaseCatalogPage {
 if(!object(value,['cacheVersion','status','columns','rows','next','visibleOnly','note'])||!text(value.cacheVersion,32)||!/^\d+$/.test(value.cacheVersion)||!['complete','truncated','permissionRequired','unsupported','unavailable'].includes(String(value.status))||!Array.isArray(value.columns)||value.columns.length>32||!value.columns.every(name=>text(name,128))||!Array.isArray(value.rows)||value.rows.length>200||!value.rows.every(row=>Array.isArray(row)&&row.length===(value.columns as unknown[]).length&&row.every(cell))||!nullable(value.next,1024)||value.visibleOnly!==true||!nullable(value.note,4096)||new TextEncoder().encode(JSON.stringify(value)).byteLength>1024*1024)throw new Error('数据库结构响应无效或超过容量限制。');
 return value as unknown as DatabaseCatalogPage;
}
