import type {DatabaseColumn} from '../models/database';
import type {GridChange,GridField} from '../models/databaseEdit';
import type {Cell} from './resultStore';

/** A deliberately conservative projection: expressions, joins and scripts are read-only. */
export function editableResultSource(sql:string|null,columns:readonly DatabaseColumn[]):{schema:string;table:string}|null {
 if(!sql||!columns.length||columns.length>200)return null;
 const identifier='(?:`(?:``|[^`])+`|"(?:""|[^"])+"|[a-zA-Z_][\\w$]*)';
 const projection=`(?:\\*|${identifier}(?:\\s*,\\s*${identifier})*)`;
 const query=new RegExp(`^\\s*SELECT\\s+${projection}\\s+FROM\\s+(${identifier})(?:\\s*\\.\\s*(${identifier}))?\\s*(?:;\\s*)?$`,'i');
 const match=query.exec(sql);if(!match)return null;
 const unquote=(name:string)=>name.startsWith('`')?name.slice(1,-1).replace(/``/g,'`'):name.startsWith('"')?name.slice(1,-1).replace(/""/g,'"'):name;
 const first=columns[0]?.origin;
 if(!first?.schema||!first.table)return null;
 if(unquote(match[2]??match[1])!==first.table||match[2]&&unquote(match[1])!==first.schema)return null;
 const seen=new Set<string>();
 for(const column of columns){const origin=column.origin;if(!origin||origin.schema!==first.schema||origin.table!==first.table||seen.has(origin.column))return null;seen.add(origin.column);}
 return {schema:first.schema,table:first.table};
}
export function originalGridRow(columns:readonly DatabaseColumn[],cells:readonly (Cell|null)[],primary:readonly string[]):GridField[]{
 if(cells.length!==columns.length||cells.some(cell=>!cell||cell.truncated||cell.binary))throw new Error('原始行已淘汰，或包含二进制和截断值，无法编辑。');
 const fields=columns.map((column,index)=>({column:column.origin!.column,value:cells[index]!.isNull?null:cells[index]!.value}));
 if(!primary.length||primary.some(name=>!fields.some(field=>field.column===name&&field.value!==null)))throw new Error('结果未包含完整主键，无法编辑。');
 return fields;
}
export interface PendingGridRow {row:number;change:GridChange}
export function gridEditBytes(rows:readonly PendingGridRow[]):number {return new TextEncoder().encode(JSON.stringify(rows)).byteLength;}
export function resultSetLabel(columns:readonly DatabaseColumn[],id:string):string {
 const origin=columns[0]?.origin;
 return origin&&columns.every(col=>col.origin?.schema===origin.schema&&col.origin.table===origin.table)?`${origin.schema}.${origin.table}`:`结果 ${id}`;
}
