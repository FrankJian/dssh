import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";

/** One decision per terminal window, also used by bulk close and pane actions. */
export function useTerminalCloseGuard(running: ReadonlySet<string>) {
  const runningRef = useRef(running);
  runningRef.current = running;
  const disconnect = useRef<(() => void) | undefined>(undefined);
  const [title, setTitle] = useState<string | null>(null);
  const decision = useRef<((confirmed: boolean) => void) | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const decide = useCallback((confirmed: boolean) => {
    decision.current?.(confirmed);
    decision.current = null;
    setTitle(null);
  }, []);

  useEffect(() => () => { decision.current?.(false); }, []);
  useEffect(() => {
    if (title === null) return;
    const previous = document.activeElement;
    cancelRef.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        decide(false);
      } else if (event.key === "Tab") {
        const buttons = cancelRef.current?.parentElement?.querySelectorAll<HTMLButtonElement>("button");
        if (!buttons?.length) return;
        event.preventDefault();
        const index = [...buttons].indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    };
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("keydown", handleKey, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [decide, title]);

  const confirmClose = useCallback((sessionIds: string[], label: string, allowDisconnect?: () => void): Promise<boolean> => {
    if (decision.current) return Promise.resolve(false);
    if (!allowDisconnect && !sessionIds.some((id) => runningRef.current.has(id))) return Promise.resolve(true);
    return new Promise((resolve) => {
      decision.current = resolve;
      disconnect.current = allowDisconnect;
      setTitle(label);
    });
  }, []);

  const remote = !!disconnect.current;
  const closeDialog = title === null ? null : createPortal(
    <div className="profile-editor-backdrop" role="presentation">
      <section aria-label="确认关闭运行中的终端" aria-modal="true" className="detached-close-dialog" role="alertdialog">
        <header className="profile-editor__topbar"><h2>{remote ? "关闭 SSH 终端？" : "任务仍在运行"}</h2></header>
        <div className="detached-close-dialog__body">
          {remote
            ? <p>“关闭并中断任务”会运行远端清理命令，必要时强制结束“{title}”的前台任务和登录 Shell。普通断开可能留下前台任务或中断后台作业。</p>
            : <p>“{title}”中有任务正在运行，关闭会中断任务。是否继续关闭？</p>}
          <footer className="s3-dialog-actions">
            <button className="button button--secondary" onClick={() => decide(false)} ref={cancelRef} type="button">保留窗口</button>
            {remote && <Button onClick={() => { disconnect.current?.(); decide(true); }} variant="secondary">普通断开</Button>}
            <Button onClick={() => decide(true)} variant="primary">关闭并中断任务</Button>
          </footer>
        </div>
      </section>
    </div>, document.body,
  );
  return { confirmClose, closeDialog, cancelClose: () => { if (decision.current) decide(false); } };
}
