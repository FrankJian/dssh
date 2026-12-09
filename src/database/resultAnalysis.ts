import Decimal from "decimal.js";
import type { Cell } from "./resultStore";
const Exact=Decimal.clone({precision:4096,toExpNeg:-100,toExpPos:100});
export interface SelectionStatistics { cells:number; nulls:number; empty:number; numeric:number; excluded:number; sum:string|null; min:string|null; max:string|null }
export function selectionStatistics(rows:Cell[][],numericColumns:boolean[]):SelectionStatistics {
  let bytes=0;const encoder=new TextEncoder();
  const result:SelectionStatistics={cells:0,nulls:0,empty:0,numeric:0,excluded:0,sum:null,min:null,max:null};
  let sum=new Exact(0),min:Decimal|null=null,max:Decimal|null=null;
  for(const row of rows)for(let i=0;i<row.length;i++){
    const cell=row[i];if(++result.cells>10_000 || cell.truncated)throw new Error();
    bytes+=encoder.encode(cell.value).byteLength;if(bytes>8*1024*1024)throw new Error();
    if(cell.isNull){result.nulls++;continue;}if(!cell.value.length)result.empty++;
    if(!numericColumns[i] || cell.binary)continue;
    const match=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?$/.exec(cell.value);
    if(!match || cell.value.length>1024 || Math.abs(Number(match[1]??0))>1000){result.excluded++;continue;}
    const value=new Exact(cell.value);result.numeric++;sum=sum.plus(value);min=min===null||value.lt(min)?value:min;max=max===null||value.gt(max)?value:max;
  }
  if(result.numeric){result.sum=sum.toString();result.min=min!.toString();result.max=max!.toString();}
  return result;
}
/** Validate in a worker, but retain literal tokens rather than stringify parsed JS numbers. */
export function formatJsonDetail(value:string):string {
  if(value.length>8192)throw new Error();JSON.parse(value);
  let depth=0,quoted=false,escape=false,output="";
  const newline=()=>"\n"+"  ".repeat(depth);
  for(const c of value){
    if(quoted){output+=c;if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')quoted=false;continue;}
    if(c==='"'){quoted=true;output+=c;}
    else if(c==='{'||c==='['){if(++depth>64)throw new Error();output+=c+newline();}
    else if(c==='}'||c===']'){depth--;output+=newline()+c;}
    else if(c===',')output+=c+newline();else if(c===':')output+=': ';else if(!/\s/.test(c))output+=c;
    if(output.length>128*1024)throw new Error();
  }
  return output;
}
