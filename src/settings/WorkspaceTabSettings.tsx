import { useId, useState, useSyncExternalStore } from "react";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import {
  getWorkspaceTabWidth, setWorkspaceTabWidth, subscribeWorkspaceTabWidth,
  WORKSPACE_TAB_WIDTH_DEFAULT, WORKSPACE_TAB_WIDTH_MIN, WORKSPACE_TAB_WIDTH_MAX,
} from "./workspaceTabWidthStore";

export function WorkspaceTabSettings() {
  const width = useSyncExternalStore(subscribeWorkspaceTabWidth, getWorkspaceTabWidth);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  function save(value: number) {
    try {
      setWorkspaceTabWidth(value);
      setDraft(null);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存标签宽度失败。");
    }
  }
  function commit(text: string) {
    const next = text.trim() ? Number(text) : Number.NaN;
    if (!Number.isInteger(next) || next < WORKSPACE_TAB_WIDTH_MIN || next > WORKSPACE_TAB_WIDTH_MAX) {
      setError(`请输入 ${WORKSPACE_TAB_WIDTH_MIN}～${WORKSPACE_TAB_WIDTH_MAX} 之间的整数。`);
      return;
    }
    save(next);
  }
  return <section className="workspace-tab-settings" aria-label="工作区标签设置">
    <header className="settings-section__head">
      <h3>工作区标签</h3>
      <IconButton label="恢复默认标签宽度（150px）" disabled={width === WORKSPACE_TAB_WIDTH_DEFAULT && draft === null}
        onClick={() => save(WORKSPACE_TAB_WIDTH_DEFAULT)}><Icon name="refresh" width="14" height="14" /></IconButton>
    </header>
    <label className="workspace-tab-settings__row" htmlFor={id}>
      <span className="settings-field__label">标签宽度</span>
      <span className="workspace-tab-settings__controls" data-invalid={Boolean(error)}>
        <input id={id} type="number" min={WORKSPACE_TAB_WIDTH_MIN} max={WORKSPACE_TAB_WIDTH_MAX} step={1}
          aria-label="标签宽度" aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
          value={draft ?? String(width)} onChange={event => { setDraft(event.currentTarget.value); setError(null); }}
          onBlur={event => commit(event.currentTarget.value)} onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDraft(null); setError(null); }
          }} />
        <span aria-hidden="true">px</span>
      </span>
    </label>
    {error ? <p className="terminal-color-settings__error" role="alert" id={`${id}-error`}>{error}</p> : null}
  </section>;
}
