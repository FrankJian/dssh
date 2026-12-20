import type {Collection} from './workspaceDocument';
import type {Request} from './model';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
export function WorkspaceOverview({collections,requests,environmentCount,onCreate,onOpen,onImport,onRequest,onCollection}:{collections:Collection[];requests:Request[];environmentCount:number;onCreate:()=>void;onOpen:()=>void;onImport:()=>void;onRequest:()=>void;onCollection:(id:string)=>void}){
 return <section className="api-overview" aria-label={requests.length?'API 总览':'空请求集合'}>
  <div className="api-overview-stats"><div><strong>{collections.length}</strong><span>Collections</span></div><div><strong>{environmentCount}</strong><span>Environments</span></div></div>
  <h3>快捷操作</h3><div className="api-overview-actions"><Button variant="ghost" onClick={onCreate}><Icon name="plus"/>新建集合</Button><Button variant="ghost" onClick={onOpen}><Icon name="folderOpen"/>打开集合</Button><Button variant="ghost" onClick={onImport}><Icon name="download"/>导入集合</Button></div>
  <div className="api-overview-section"><h3>Collections</h3><IconButton label="新建请求" onClick={onRequest}><Icon name="filePlus"/></IconButton></div>
  <div className="api-overview-collections">{collections.map(c=><button className="api-overview-collection" key={c.id} onClick={()=>onCollection(c.id)}><Icon name="stackedHexagon"/><span><strong>{c.name}</strong><small>{requests.filter(r=>r.collection===c.name).length} 个请求 · {c.folders.length} 个文件夹</small></span><Icon name="chevron-right"/></button>)}</div>
 </section>;
}
