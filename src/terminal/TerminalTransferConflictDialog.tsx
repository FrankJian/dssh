import { useState } from "react";
import type { TerminalTransferConflictEvent } from "../services/sshSessionService";
import { toast } from "../ui/ToastHost";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";

interface TerminalTransferConflictDialogProps {
  conflict: TerminalTransferConflictEvent;
  onResolve: (conflict: TerminalTransferConflictEvent, overwrite: boolean) => Promise<void>;
}

export function TerminalTransferConflictDialog({ conflict, onResolve }: TerminalTransferConflictDialogProps) {
  const [busy, setBusy] = useState(false);

  async function resolve(overwrite: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await onResolve(conflict, overwrite);
    } catch (error) {
      toast(error instanceof Error ? error.message : "无法处理同名文件。", "error");
      setBusy(false);
    }
  }

  return <Dialog
    busy={busy}
    className="terminal-transfer-conflict"
    descriptionId="zmodem-conflict-description"
    initialFocusSelector="[data-conflict-skip]"
    onClose={() => void resolve(false)}
    title="文件已存在"
    footer={<>
      <Button data-conflict-skip disabled={busy} onClick={() => void resolve(false)} variant="secondary">跳过</Button>
      <Button disabled={busy} onClick={() => void resolve(true)} variant="danger">{busy ? "正在处理…" : "覆盖文件"}</Button>
    </>}
  >
    <div className="terminal-transfer-conflict__lead">
      <Icon name="fileTerminal" height="18" width="18" />
      <p id="zmodem-conflict-description">sz 下载已暂停。请选择如何处理这个同名文件。</p>
    </div>
    <section className="terminal-transfer-conflict__file" aria-label="同名文件">
      <span className="terminal-transfer-conflict__file-mark"><Icon name="fileTerminal" height="20" width="20" /></span>
      <span className="terminal-transfer-conflict__file-copy">
        <span className="terminal-transfer-conflict__file-label">本地文件</span>
        <code title={conflict.fileName}>{conflict.fileName}</code>
      </span>
      <span className="terminal-transfer-conflict__file-size">{formatFileSize(conflict.fileSize)}</span>
    </section>
    <div className="terminal-transfer-conflict__protection">
      <span className="terminal-transfer-conflict__protection-mark"><Icon name="shield" height="18" width="18" /></span>
      <div>
        <strong>覆盖保护</strong>
        <p>下载会先写入临时文件，完整成功后才替换本地文件。</p>
      </div>
    </div>
  </Dialog>;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}
