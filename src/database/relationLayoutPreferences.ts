/**
 * Relationship-graph geometry is window-local and stored under its own key.
 * It never shares the editor-ratio allowlist and cannot contain rows, SQL or
 * selected-cell data.
 */
export interface RelationGraphLayout {positions:Record<string,{x:number;y:number}>;scale:number;pan:{x:number;y:number}}
const LIMIT=64*1024;
const validId=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=512&&new TextEncoder().encode(value).byteLength<=512&&!/[\x00-\x1f\x7f]/.test(value);
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
export function relationLayoutStorageKey(scope:string,profileId:string,schema:string|null,table:string){
 if(!validId(scope)||!validId(profileId)||!validId(table))throw new Error('关系图布局标识无效。');
 return `dssh.database.relation.v1.${encodeURIComponent(scope)}.${encodeURIComponent(profileId)}.${encodeURIComponent(schema??'')}.${encodeURIComponent(table)}`;
}
export function parseRelationGraphLayout(value:unknown):RelationGraphLayout|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const candidate=value as Partial<RelationGraphLayout>;
 const rawKeys=Object.keys(value);
 if(rawKeys.length!==3||rawKeys.some(key=>!['positions','scale','pan'].includes(key))||!finite(candidate.scale)||candidate.scale<.25||candidate.scale>2||!candidate.pan||!finite(candidate.pan.x)||!finite(candidate.pan.y)||Math.abs(candidate.pan.x)>1e7||Math.abs(candidate.pan.y)>1e7||!candidate.positions||typeof candidate.positions!=='object'||Array.isArray(candidate.positions))return null;
 const entries=Object.entries(candidate.positions);
 if(entries.length>100)return null;
 for(const [id,point] of entries){
  if(!validId(id)||['__proto__','constructor','prototype'].includes(id)||!point||typeof point!=='object'||Array.isArray(point)||Object.keys(point).length!==2||!finite(point.x)||!finite(point.y)||Math.abs(point.x)>1e7||Math.abs(point.y)>1e7)return null;
 }
 return {positions:Object.fromEntries(entries),scale:candidate.scale,pan:{x:candidate.pan.x,y:candidate.pan.y}};
}
export function readRelationGraphLayout(storage:Pick<Storage,'getItem'>,scope:string,profileId:string,schema:string|null,table:string):RelationGraphLayout|null{
 try{
  const raw=storage.getItem(relationLayoutStorageKey(scope,profileId,schema,table));
  if(raw===null||raw.length>LIMIT||new TextEncoder().encode(raw).byteLength>LIMIT)return null;
  return parseRelationGraphLayout(JSON.parse(raw));
 }catch{return null;}
}
export function writeRelationGraphLayout(storage:Pick<Storage,'setItem'>,scope:string,profileId:string,schema:string|null,table:string,value:RelationGraphLayout){
 const layout=parseRelationGraphLayout(value);
 if(!layout)throw new Error('关系图布局无效，未保存。');
 const json=JSON.stringify(layout);
 if(new TextEncoder().encode(json).byteLength>LIMIT)throw new Error('关系图布局超过保存上限。');
 try{storage.setItem(relationLayoutStorageKey(scope,profileId,schema,table),json);}catch{throw new Error('关系图布局保存失败，当前视图仍保留。');}
}
