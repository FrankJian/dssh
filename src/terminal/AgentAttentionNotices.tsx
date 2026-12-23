import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import type { AgentAttentionTarget } from "../services/agentAttentionService";
export interface AgentAttentionNotice { target: AgentAttentionTarget; title: string }
export function AgentAttentionNotices({ notices, requestIds, onOpen }: { notices: AgentAttentionNotice[]; requestIds: string[]; onOpen: (target: AgentAttentionTarget) => void }) {
  const seen = useRef(new Set<string>());
  const [visible, setVisible] = useState<(AgentAttentionNotice & { expires: number })[]>([]);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const paused = visible.some(notice => notice.target.requestId === hovered || notice.target.requestId === focused);
  useEffect(() => {
    const valid = new Set(notices.map(n => n.target.requestId));
    const fresh = notices.filter(n => !seen.current.has(n.target.requestId));
    for (const notice of fresh) seen.current.add(notice.target.requestId);
    const live = new Set(requestIds);
    for (const id of seen.current) if (!live.has(id)) seen.current.delete(id);
    setVisible(current => [...fresh.map(n => ({ ...n, expires: Date.now() + 8000 })), ...current.filter(n => valid.has(n.target.requestId))].slice(0, 3));
  }, [notices, requestIds]);
  const nextExpiry = visible.reduce((min, n) => Math.min(min, n.expires), Infinity);
  useEffect(() => { if (paused || !Number.isFinite(nextExpiry)) return; const timer = setTimeout(() => setVisible(current => current.filter(n => n.expires > Date.now())), Math.max(1, nextExpiry - Date.now())); return () => clearTimeout(timer); }, [nextExpiry, paused]);
  function dismiss(id: string) { setVisible(current => current.filter(n => n.target.requestId !== id)); }
  return <div aria-live="polite" className="command-completion-notices agent-attention-notices">
    {visible.filter(notice => notices.some(current => current.target.requestId === notice.target.requestId)).map(({ target, title }) => <div className="command-completion-notice" key={target.requestId} onMouseEnter={() => setHovered(target.requestId)} onMouseLeave={() => setHovered(null)} onFocus={() => setFocused(target.requestId)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null); }}>
      <button type="button" className="command-completion-notice__open" aria-label={`${target.kind === "completion" ? "任务已完成" : "需要你处理"}，前往终端 ${title}`} onClick={() => { dismiss(target.requestId); onOpen(target); }}>
        <span className="command-completion-notice__icon"><Icon name="info" width="16" height="16" /></span><span className="command-completion-notice__text"><strong>{target.kind === "completion" ? "编程智能体任务已完成" : "编程智能体需要你处理"}</strong><span title={title}>{title}</span></span><Icon name="arrowRight" width="14" height="14" />
      </button><button type="button" className="toast__close" aria-label={`关闭 ${title} 的${target.kind === "completion" ? "完成" : "交互"}提醒`} onClick={() => dismiss(target.requestId)}><Icon name="close" width="13" height="13" /></button>
    </div>)}
  </div>;
}
