import type {Cell} from './resultStore.ts';
import type {RelationEdge} from './relationGraph.ts';

/**
 * Finds a relation only when the selected row has every key column from the
 * same real origin. Expressions and truncated/NULL keys never trigger a jump.
 */
export function relatedRowJump(
  edges:ReadonlyArray<RelationEdge>,
  columns:ReadonlyArray<{origin?:{schema:string;table:string;column:string}|null}>,
  cells:ReadonlyArray<Cell|null>,
):{ok:true;edge:RelationEdge;values:string[]}|{ok:false;message:string} {
  let lastError="结果行没有可用的真实外键来源。";
  for(const edge of edges){
    const source=edge.from;
    const values:string[]=[];
    let valid=true;
    for(const column of edge.foreignKey.columns){
      const index=columns.findIndex(item=>item.origin?.column===column&&item.origin.table===source.table&&(!source.schema||item.origin.schema===source.schema));
      if(index<0){valid=false;break;}
      const cell=cells[index];
      if(!cell||cell.isNull){valid=false;lastError="外键值为 NULL，无法定位关联行。";break;}
      if(cell.truncated){valid=false;lastError="外键值仅为截断预览，无法可靠跳转。";break;}
      values.push(cell.value);
    }
    if(valid)return {ok:true,edge,values};
  }
  return {ok:false,message:lastError};
}
