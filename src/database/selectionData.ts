import type { Cell } from "./resultStore";
export type GridPoint = [number, number];
export interface GridSelection { anchor: GridPoint; focus: GridPoint }
export function selectionBounds(selection: GridSelection) {
  return { top: Math.min(selection.anchor[0], selection.focus[0]), bottom: Math.max(selection.anchor[0], selection.focus[0]), left: Math.min(selection.anchor[1], selection.focus[1]), right: Math.max(selection.anchor[1], selection.focus[1]) };
}
export function selectedCells(selection: GridSelection, read: (row: number, col: number) => Cell | null): Cell[][] {
  const {top,bottom,left,right}=selectionBounds(selection);
  if ((bottom-top+1)*(right-left+1)>10_000) throw new Error("选区超过 10,000 个单元格，请缩小范围或导出。");
  const result: Cell[][]=[];let bytes=0;const encoder=new TextEncoder();
  for(let row=top;row<=bottom;row++){
    const cells:Cell[]=[];
    for(let col=left;col<=right;col++){
      const cell=read(row,col);
      if(!cell)throw new Error("选区包含已淘汰批次，无法读取完整选区。");
      if(cell.truncated)throw new Error("选区包含截断预览，无法当作完整值使用。");
      // Reserve escaped TSV bytes as well as separators before retaining each value.
      const text=cell.isNull?"NULL":cell.binary?`\\x${cell.value}`:cell.value;
      bytes+=encoder.encode(text).byteLength+(text.match(/"/g)?.length??0)+3;
      if(bytes>8*1024*1024)throw new Error("选区超过 8 MiB，请缩小范围或导出。");
      cells.push(cell);
    }
    result.push(cells);
  }
  return result;
}
export function selectionTsv(cells: Cell[][]):string {
  return cells.map(row=>row.map(cell=>{
    const text=cell.isNull?"NULL":cell.binary?`\\x${cell.value}`:cell.value;
    return /[\t\r\n"]/.test(text)?`"${text.replace(/"/g,'""')}"`:text;
  }).join('\t')).join('\n');
}
