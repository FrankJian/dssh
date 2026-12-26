import { useState } from "react";
import { copyToolText } from "../services/toolsService";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

export function AiRequestError({message,details}:{message:string;details:Record<string,unknown>}) {
  const [state,setState] = useState<"idle"|"copying"|"done"|"error">("idle");
  const text=JSON.stringify(details,null,2);
  async function copy() {
    setState("copying");
    try {
      await copyToolText(message+"\n\n"+text);
      setState("done");
    } catch { setState("error"); }
  }
  return <details className="ai-request-error">
    <summary>查看错误详情（已脱敏）</summary>
    <div className="ai-request-error__actions">
      <Button variant="ghost" disabled={state==="copying"} onClick={()=>void copy()}>
        <Icon name={state==="done"?"check":"copy"} width="14" height="14"/>
        {state==="done"?"已复制":"复制错误详情"}
      </Button>
      <span role="status">{state==="error"?"复制失败，可选中下方文字复制。":""}</span>
    </div>
    <pre tabIndex={0} aria-label="脱敏错误详情">{text}</pre>
  </details>;
}
