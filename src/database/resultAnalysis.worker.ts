import { formatJsonDetail, selectionStatistics } from "./resultAnalysis";
import type { Cell } from "./resultStore";
self.onmessage=(event:MessageEvent<{kind:"statistics";cells:Cell[][];numericColumns:boolean[]}|{kind:"json";value:string}>)=>{
  try {const r=event.data;self.postMessage({value:r.kind==="statistics"?selectionStatistics(r.cells,r.numericColumns):formatJsonDetail(r.value)});}
  catch{self.postMessage({error:"无法处理此范围或内容，原值已保留。"});}
};
