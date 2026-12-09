import type {Cell} from './resultStore.ts';

export type ExportFormat='csv'|'jsonl';
export interface ExportColumn {name:string}
export interface ExportRowRange {totalRows:number;evictedThrough:number}

const needsQuote=/[",\r\n]/;
const CRLF='\r\n';

export function csvField(cell:Cell):string{
 if(cell.isNull)return '';
 const value=cell.binary?`\\x${cell.value}`:cell.value;
 // Quoted empty distinguishes the empty string from an unquoted CSV NULL.
 if(value==='')return '""';
 if(needsQuote.test(value))return `"${value.replace(/"/g,'""')}"`;
 return value;
}

export function csvLine(cells:Cell[]):string{
 return `${cells.map(csvField).join(',')}${CRLF}`;
}

export function csvHeader(columns:ExportColumn[]):string{
 return `${columns.map(column=>{const value=column.name;return needsQuote.test(value)?`"${value.replace(/"/g,'""')}"`:value;}).join(',')}${CRLF}`;
}

/**
 * JSON Lines without losing exact numbers or confusing NULL with the string
 * "NULL". Truncated preview cells are marked so an export cannot masquerade as
 * the complete original value; binary cells use the lowercase hex shown in the
 * grid and carry an explicit encoding tag.
 */
export function jsonLine(columns:ExportColumn[],cells:Cell[]):string{
 const fields=columns.map((column,index)=>{
  const cell=cells[index]??{value:'',isNull:true,truncated:false,binary:false};
  const key=JSON.stringify(column.name);
  let value:string;
  if(cell.isNull)value='null';
  else if(cell.truncated)value=JSON.stringify({preview:cell.value,truncated:true,...(cell.binary?{encoding:'hex'}:{})});
  else if(cell.binary)value=JSON.stringify({encoding:'hex',value:cell.value});
  else value=JSON.stringify(cell.value);
  return `${key}:${value}`;
 });
 return `{${fields.join(',')}}\n`;
}

/** One row's output, tagging display previews rather than pretending completeness. */
export function exportRow(format:'csv'|'jsonl',columns:ExportColumn[],cells:Cell[]):string{
 return format==='csv'?csvLine(cells.map(cell=>cell.truncated?{...cell,value:`${cell.value}… [预览]`}:cell)):jsonLine(columns,cells);
}

/** A row set is only exportable while every requested cell is still resident. */
export function exportRangeProblem(totalRows:number,evictedThrough:number):string|null{
 if(totalRows<=0)return '当前结果集没有可导出的行。';
 if(evictedThrough>0)return '部分结果已从缓存淘汰，不能把当前可见范围当作完整结果导出；请重新执行查询或导出后端全量结果。';
 return null;
}
