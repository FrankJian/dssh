import type {DatabaseEngineInfo} from "../models/database";
import {Button} from "../ui/Button";
import {Dialog} from "../ui/Dialog";
import {databaseEngineLabel} from "./engineInfo";
const cancellationLabels={available:"可用",permissionRequired:"权限或身份未确认",unchecked:"连接后检测",unavailable:"不可用"};
export function DatabaseCapabilitiesDialog({items,title="数据库引擎能力",loading=false,error="",onRefresh,onClose}:{items:readonly DatabaseEngineInfo[];title?:string;loading?:boolean;error?:string;onRefresh?:()=>void;onClose:()=>void}){
  const limits=new Map<string,string[]>();for(const info of items)for(const limitation of info.limitations){const engines=limits.get(limitation)??[];engines.push(databaseEngineLabel(info.capabilities.engine));limits.set(limitation,engines);}
  return <Dialog title={title} className="database-capabilities-dialog" onClose={onClose} footer={<>{onRefresh?<Button disabled={loading} onClick={onRefresh}>重新读取</Button>:null}<Button variant="primary" onClick={onClose}>关闭</Button></>}>
    {loading?<p role="status">正在读取连接能力…</p>:null}
    {error?<p className="database-error" role="alert">{error}</p>:null}
    {items.length?<><div className="database-capability-scroll" tabIndex={0} aria-label="引擎能力表格滚动区域"><table className="database-capability-table" aria-label="数据库引擎能力"><thead><tr><th>引擎</th><th>版本</th><th>SSH 隧道</th><th>服务端取消</th><th>生产只读策略</th></tr></thead><tbody>{items.map(info=><tr key={info.capabilities.engine}><th scope="row">{databaseEngineLabel(info.capabilities.engine)}</th><td>{info.serverVersion??(info.minimumVersion?`要求 ${info.minimumVersion}`:"连接后可查看")}</td><td>{info.capabilities.supportsSsh?"支持":"不适用"}</td><td>{cancellationLabels[info.cancellation]}</td><td>{info.capabilities.supportsReadOnly?"支持":"不可用"}</td></tr>)}</tbody></table></div>
      <details className="database-capability-limits" open={items.length===1}><summary>限制与说明</summary><ul>{[...limits].map(([limitation,engines])=><li key={limitation}>{engines.length<items.length?`${engines.join("、")}：`:""}{limitation}</li>)}</ul></details></>:null}
  </Dialog>;
}
