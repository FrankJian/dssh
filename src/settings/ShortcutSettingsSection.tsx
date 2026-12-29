import { useEffect, useState } from "react";
import {
  bindingFromKeyboardEvent,
  bindingFromWheelEvent,
  findShortcutConflict,
  formatShortcut,
  getShortcutBindings,
  getShortcutDefinitions,
  resetAllShortcutBindings,
  resetShortcutBinding,
  setShortcutBinding,
  shortcutDisplayParts,
  type ShortcutBinding,
  type ShortcutDefinition,
  type ShortcutCategory,
  type ShortcutId,
} from "../app/shortcuts";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";

function ShortcutRecorder({
  binding,
  definition,
  recording,
  disabled,
  onChange,
  onStart,
  onStop,
}: {
  binding: ShortcutBinding;
  definition: ShortcutDefinition;
  recording: boolean;
  disabled: boolean;
  onChange: (binding: ShortcutBinding) => void;
  onStart: () => void;
  onStop: () => void;
}) {
  useEffect(() => {
    if (!recording || disabled) return;

    const record = (next: ShortcutBinding) => {
      onChange(next);
      onStop();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector(".app-lock-screen")) { onStop(); return; }
      if (definition.input !== "key") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const next = bindingFromKeyboardEvent(event);
      if (next) record(next);
    };
    const handleWheel = (event: WheelEvent) => {
      if (document.querySelector(".app-lock-screen")) { onStop(); return; }
      if (definition.input !== "wheel") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      record(bindingFromWheelEvent(event));
    };

    // Capture at the window boundary. This prevents a command such as ⌘K from
    // opening the command palette while it is being recorded, and works even
    // if the webview does not retain button focus after a click.
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("wheel", handleWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("wheel", handleWheel, true);
    };
  }, [definition.input, disabled, onChange, onStop, recording]);

  return (
    <button
      aria-label={`修改快捷键：${definition.label}，当前 ${formatShortcut(binding)}`}
      className={`shortcut-recorder${recording ? " is-recording" : ""}`}
      disabled={disabled}
      onClick={onStart}
      title={recording
        ? definition.input === "wheel" ? "按住组合键并滚动鼠标滚轮" : "请按下新的快捷键组合"
        : `当前：${formatShortcut(binding)}，点击修改`}
      type="button"
    >
      {recording
        ? definition.input === "wheel" ? "滚动录入…" : "请按下组合键…"
        : (
          <span className="shortcut-recorder__keys">
            {shortcutDisplayParts(binding).map((key, index) => (
              <kbd className="shortcut-recorder__key" key={`${key}-${index}`}>{key}</kbd>
            ))}
          </span>
        )}
    </button>
  );
}

const categoryIcons = {
  全局: "command",
  工作区: "panelLeft",
  分屏: "columns",
  终端: "terminalTool",
  编辑器: "code",
  数据库: "database",
} satisfies Record<ShortcutCategory, IconName>;

function searchText(text: string) {
  return text.toLowerCase().replace(/\s+/g, "");
}

export function ShortcutSettingsSection({ disabled = false }: { disabled?: boolean }) {
  const [bindings, setBindings] = useState(getShortcutBindings);
  const [message, setMessage] = useState<string | null>(null);
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [query, setQuery] = useState("");
  const filter = searchText(query);
  const definitions = getShortcutDefinitions();
  const groups = (Object.keys(categoryIcons) as ShortcutCategory[]).map(category => ({
    category,
    items: definitions.filter(item => item.category === category && (
      !filter || [category, item.label, formatShortcut(bindings[item.id])].some(value => searchText(value).includes(filter))
    )),
  })).filter(group => group.items.length);
  useEffect(() => { if (disabled) setRecordingId(null); }, [disabled]);

  function updateBinding(id: ShortcutId, binding: ShortcutBinding) {
    const conflict = findShortcutConflict(id, binding, bindings);
    if (conflict) {
      setMessage(`“${formatShortcut(binding)}” 已用于“${conflict.label}”。`);
      return;
    }
    setShortcutBinding(id, binding);
    setBindings(getShortcutBindings());
    setMessage(null);
  }

  function resetBinding(id: ShortcutId) {
    resetShortcutBinding(id);
    setBindings(getShortcutBindings());
    setRecordingId(null);
    setMessage(null);
  }

  function resetAll() {
    resetAllShortcutBindings();
    setBindings(getShortcutBindings());
    setRecordingId(null);
    setMessage(null);
  }

  return (
    <section className="settings-section" aria-label="快捷键设置">
      <div className="shortcuts-section__toolbar">
        <div className="shortcuts-section__head">
          <label className="shortcuts-section__search">
            <Icon name="search" width="16" height="16" />
            <input
              type="search"
              aria-label="搜索快捷键"
              placeholder="搜索操作或快捷键"
              value={query}
              disabled={disabled}
              onFocus={() => setRecordingId(null)}
              onChange={event => { setQuery(event.target.value); setMessage(null); }}
            />
          </label>
          <Button disabled={disabled} onClick={resetAll} title="恢复全部默认快捷键" variant="ghost">
            <Icon name="refresh" height="16" width="16" />
            <span>全部恢复默认</span>
          </Button>
        </div>
        {message ? <p className="shortcut-settings__message" role="status">{message}</p> : null}
      </div>
      {groups.length === 0 && <p className="shortcuts-section__empty" role="status">没有匹配的快捷键</p>}
      {groups.map(({ category, items }) => (
        <div className="shortcut-group" key={category}>
          <h4>
            <Icon name={categoryIcons[category]} width="16" height="16" />
            {category}
            <span>{items.length}</span>
          </h4>
          <div className="shortcut-group__rows">
            {items.map((definition) => {
              const binding = bindings[definition.id];
              return (
                <div className="shortcut-row" key={definition.id}>
                  <span className="shortcut-row__label" title={definition.description}>{definition.label}</span>
                  <div className="shortcut-row__actions">
                    <ShortcutRecorder
                      binding={binding}
                      definition={definition}
                      recording={recordingId === definition.id}
                      disabled={disabled}
                      onChange={(next) => updateBinding(definition.id, next)}
                      onStart={() => setRecordingId(definition.id)}
                      onStop={() => setRecordingId(null)}
                    />
                    {binding !== definition.defaultBinding && (
                      <button
                        aria-label={`恢复默认快捷键：${definition.label}`}
                        className="shortcut-reset"
                        disabled={disabled}
                        onClick={() => resetBinding(definition.id)}
                        title="恢复默认快捷键"
                        type="button"
                      >
                        <Icon name="refresh" height="16" width="16" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
