import { useState } from "react";
import type { AiOptions } from "../models/ai";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { SegmentedControl } from "../ui/SegmentedControl";

type Mode = AiOptions["approvalMode"];
export const defaultModes = [
  { value: "ask", label: "永远问我" },
  { value: "auto", label: "帮我决策" },
] as const;
const modes = [...defaultModes, { value: "bypass", label: "Bypass" }] as const;
const descriptions = {
  ask: "除本对话已授权的同类命令外，每次调用工具前都需要你确认。",
  auto: "自动执行常见只读检查和已授权连接。修改、敏感访问及无法判断的操作会先询问你。",
  bypass: "允许本会话直接执行命令、修改或删除文件、调用外部工具，不再逐次询问。仅在信任当前任务时开启。",
};

export function AiPermissions({ mode, disabled, onChange, getGrantCount, onRevoke }: {
  getGrantCount: () => number; onRevoke: () => void;
  mode: Mode; disabled: boolean; onChange: (mode: Mode) => void;
}) {
  const [grantCount, setGrantCount] = useState(0);
  const [draft, setDraft] = useState<Mode | null>(null);
  const close = () => setDraft(null);
  const label = modes.find(item => item.value === mode)?.label;
  return <>
    <IconButton label={`工具权限 · ${label}`} disabled={disabled} aria-haspopup="dialog"
      className={mode === "bypass" ? "ai-permissions__trigger ai-permissions--bypass" : "ai-permissions__trigger"}
      active={mode === "ask"} onClick={() => { setGrantCount(getGrantCount()); setDraft(mode); }}>
      <Icon name={mode === "ask" ? "lock" : "shield"} width="16" height="16" />
    </IconButton>
    {draft && !disabled && <Dialog title="当前会话工具权限" onClose={close} className="ai-permissions"
      footer={<>
        <Button onClick={close}>取消</Button>
        <Button variant={draft === "bypass" ? "danger" : "primary"} onClick={() => { onChange(draft); close(); }}>
          {draft === "bypass" ? "允许 Bypass" : "应用"}
        </Button>
      </>}>
      <SegmentedControl label="工具权限" options={modes} value={draft} onChange={setDraft} />
      <p role="status" className={draft === "bypass" ? "ai-permissions--bypass" : ""}>{descriptions[draft]}</p>
      {grantCount > 0 && <Button onClick={() => { onRevoke(); close(); }}>
        撤销本对话的命令授权（{grantCount}）
      </Button>}
    </Dialog>}
  </>;
}
