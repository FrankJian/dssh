/** Machine/window-local layout only. Never store SQL, results, sessions or grants here. */
export interface DatabaseLayoutPreferences {version:1;spaceId:string;editorRatios:Record<string,number>}
export const defaultDatabaseEditorRatio=.45;
const validId=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=128&&new TextEncoder().encode(value).byteLength<=128&&!/[\x00-\x1f\x7f]/.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const keys=(value:object,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));
export function databaseLayoutStorageKey(scope:string){if(!validId(scope))throw new Error('数据库窗口标识无效。');return `dssh.database.layout.v1.${encodeURIComponent(scope)}`;}
export function parseDatabaseLayout(value:unknown):DatabaseLayoutPreferences|null {
 if(!value||typeof value!=='object'||Array.isArray(value)||!keys(value,['version','spaceId','editorRatios']))return null;
 const candidate=value as Partial<DatabaseLayoutPreferences>;
 if(candidate.version!==1||!(candidate.spaceId===''||validId(candidate.spaceId))||!candidate.editorRatios||typeof candidate.editorRatios!=='object'||Array.isArray(candidate.editorRatios))return null;
 const entries=Object.entries(candidate.editorRatios);if(entries.length>256||entries.some(([id,ratio])=>!validId(id)||typeof ratio!=='number'||!Number.isFinite(ratio)||ratio<.2||ratio>.75))return null;
 return {version:1,spaceId:candidate.spaceId,editorRatios:Object.fromEntries(entries)};
}
export const emptyDatabaseLayout=():DatabaseLayoutPreferences=>({version:1,spaceId:'',editorRatios:{}});
export function readDatabaseLayout(storage:Pick<Storage,'getItem'>,scope:string):{layout:DatabaseLayoutPreferences;error:string} {
 try {const raw=storage.getItem(databaseLayoutStorageKey(scope));if(raw===null)return {layout:emptyDatabaseLayout(),error:''};if(raw.length>65536||new TextEncoder().encode(raw).byteLength>65536)throw new Error();const layout=parseDatabaseLayout(JSON.parse(raw));if(!layout)throw new Error();return {layout,error:''};}
 catch{return {layout:emptyDatabaseLayout(),error:'数据库布局无法读取，已使用默认布局。'};}
}
export function writeDatabaseLayout(storage:Pick<Storage,'setItem'>,scope:string,value:DatabaseLayoutPreferences){
 const layout=parseDatabaseLayout(value);if(!layout)throw new Error('数据库布局无效，未保存。');const json=JSON.stringify(layout);if(new TextEncoder().encode(json).byteLength>65536)throw new Error('数据库布局超过保存上限。');
 try{storage.setItem(databaseLayoutStorageKey(scope),json);}catch{throw new Error('数据库布局保存失败，当前布局与 SQL 仍保留。');}
}
export function rememberDatabaseEditorRatio(layout:DatabaseLayoutPreferences,profileId:string,ratio:number):DatabaseLayoutPreferences {
 if(!validId(profileId)||!Number.isFinite(ratio)||ratio<.2||ratio>.75)throw new Error('数据库编辑器比例无效。');
 const entries=Object.entries(layout.editorRatios).filter(([id])=>id!==profileId);entries.push([profileId,ratio]);
 return {version:1,spaceId:layout.spaceId,editorRatios:Object.fromEntries(entries.slice(-256))};
}

export function databaseEditorRatio(layout:DatabaseLayoutPreferences,profileId:string){return Object.prototype.hasOwnProperty.call(layout.editorRatios,profileId)?layout.editorRatios[profileId]:defaultDatabaseEditorRatio;}
