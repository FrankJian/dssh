import {useEffect,useState} from "react";
import type {DatabaseProductionApproval,DatabaseProductionStatus,DatabaseUnlockScope,DatabaseSqlRisk} from "../models/database";
import {Dialog} from "../ui/Dialog";
import {Button} from "../ui/Button";
import {SelectMenu} from "../ui/SelectMenu";

const riskLabels:Record<DatabaseSqlRisk,string>={missingWhere:"UPDATE / DELETE 没有 WHERE，可能影响整表。",destructiveDdl:"包含破坏性结构变更，可能删除对象或数据。",unknownStatement:"包含无法可靠分类的语句或函数，可能产生副作用。",multipleStatements:"整段脚本作为本次提交审批，不承诺整批原子性。",writeTransaction:"当前事务尚未结束，本次操作仍需确认。",executesAnalysis:"此计划分析会实际执行被分析语句。"};
export function DatabaseApprovalDialog({approval,status,busy,error,onCancel,onConfirm}:{approval:DatabaseProductionApproval;status:DatabaseProductionStatus;busy:boolean;error:string;onCancel:()=>void;onConfirm:(name:string,scope:DatabaseUnlockScope)=>void}) {
  const [name,setName]=useState("");
  const [scope,setScope]=useState(approval.unlockRequired?"once":"current");
  const [created]=useState(()=>performance.now());const [elapsed,setElapsed]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>setElapsed(Math.floor((performance.now()-created)/1000)),250);return ()=>clearInterval(timer);},[created]);
  const remaining=Math.max(0,approval.expiresInSeconds-elapsed);
  const needsName=approval.unlockRequired || status.locked || scope==="300" || scope==="900";
  const target=approval.config.target;
  return <Dialog title="确认生产操作" className="database-approval-dialog" busy={busy} onClose={onCancel} footer={<><Button disabled={busy} onClick={onCancel}>取消</Button><Button variant="primary" disabled={busy || remaining===0 || (needsName && name!==approval.config.name) || (scope==="current" && status.locked)} onClick={()=>onConfirm(name,scope==="current"?{kind:"current"}:scope==="once"?{kind:"once"}:{kind:"timed",seconds:Number(scope)})}>确认并执行</Button></>}>
    <div className="database-approval">
      <dl><dt>连接</dt><dd>{approval.config.name}</dd><dt>目标</dt><dd>{target.kind==="network"?`${target.username}@${target.host}:${target.port} / ${target.database}${target.schema?` / ${target.schema}`:""}`:target.path}</dd><dt>实际上下文</dt><dd>{approval.context.database} · {approval.context.currentUser} · {approval.context.currentSchema??"无当前 schema"}<br/>search_path: {approval.context.searchPath}</dd><dt>提交范围</dt><dd>{approval.statementCount?`${approval.statementCount} 条语句` : "语句数量未知"} · 下方完整 SQL</dd></dl>
      {approval.risks.length?<ul className="database-warning" aria-label="生产操作风险">{approval.risks.map(risk=><li key={risk}>{riskLabels[risk]}</li>)}</ul>:null}
      <textarea aria-label="本次审批 SQL" readOnly spellCheck={false} value={approval.sql}/>
      <label>授权范围<SelectMenu ariaLabel="生产授权范围" value={scope} onChange={setScope} options={[...(!status.locked?[{value:"current",label:`沿用当前授权 · 剩余 ${status.remainingSeconds??0} 秒`}]:[]),{value:"once",label:"仅本次提交"},{value:"300",label:"限时 5 分钟（每次仍需确认）"},{value:"900",label:"限时 15 分钟（每次仍需确认）"}]}/></label>
      {needsName?<label>输入连接名确认：{approval.config.name}<input aria-label="确认连接名" autoComplete="off" value={name} onChange={event=>setName(event.target.value)}/></label>:null}
      <p className="database-muted" role="status">{remaining?`本次审批将在 ${remaining} 秒后失效。` : "本次审批已过期，请取消后重新运行。"}</p>
      {error?<p role="alert" className="database-error">{error}</p>:null}
    </div>
  </Dialog>;
}
