import { isMacOS } from "../platform.ts";

/**
 * Application shortcuts are intentionally defined in one place. The same
 * definitions drive the settings UI, the global window handler and xterm's
 * custom key handler, so changing a binding never leaves a stale shortcut in
 * the terminal.
 */
export const ACTION_SHORTCUT_IDS = [
  "openSettings", "newLocalTerminal", "newConnection", "showConnections",
  "toggleSidebar", "toggleAssistant", "toggleZenMode", "focusTerminal",
  "splitHorizontal", "splitVertical", "nextPane", "previousPane", "closePane",
  "nextTab", "previousTab", "closeTab",
] as const;
export type ActionShortcutId = typeof ACTION_SHORTCUT_IDS[number];
export const EDITOR_SHORTCUT_IDS = ["editorNewFile", "editorSave", "editorSaveAll", "editorSaveAs", "editorCloseFile", "editorQuickOpen", "editorCommands", "editorFind", "editorReplace", "editorSearch", "editorSplitHorizontal", "editorSplitVertical", "editorGoToLine"] as const;
export type EditorShortcutId = typeof EDITOR_SHORTCUT_IDS[number];
/** Database actions only dispatch while a SQL pane owns focus. */
export const DATABASE_SHORTCUT_IDS = ["databaseRun", "databaseRunScript", "databaseCancel", "databaseSaveQuery", "databaseExplain", "databaseExport"] as const;
export type DatabaseShortcutId = typeof DATABASE_SHORTCUT_IDS[number];

export function cycleItem(ids: readonly string[], current: string | null, step: number): string | null {
  if (!ids.length) return null;
  const index = current === null ? -1 : ids.indexOf(current);
  if (index < 0) return step < 0 ? ids[ids.length - 1] : ids[0];
  return ids[((index + step) % ids.length + ids.length) % ids.length];
}

export type ShortcutId = ActionShortcutId | EditorShortcutId | DatabaseShortcutId
  | "commandPalette"
  | "lockApp"
  | "toggleTerminalFullscreen"
  | "exitFocusMode"
  | "increaseTerminalFont"
  | "decreaseTerminalFont"
  | "resetTerminalFont"
  | "copyTerminalSelection"
  | "pasteTerminalClipboard"
  | "adjustTerminalFontWheel";

export type ShortcutCategory = "全局" | "工作区" | "分屏" | "终端" | "编辑器" | "数据库";
export type ShortcutInput = "key" | "wheel";

export interface ShortcutBinding {
  /** `primary` maps to Cmd on macOS and Ctrl on Windows/Linux. */
  primary: boolean;
  /** Actual Control key, independently of the platform's primary modifier. */
  control?: boolean;
  shift: boolean;
  alt: boolean;
  /** A normalized KeyboardEvent.key, or `Wheel` for mouse-wheel gestures. */
  key: string;
}

export interface ShortcutDefinition {
  id: ShortcutId;
  category: ShortcutCategory;
  label: string;
  description: string;
  input: ShortcutInput;
  defaultBinding: ShortcutBinding;
}

const SHORTCUT_STORAGE_KEY = "dssh.shortcuts.v1";

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    id: "commandPalette",
    category: "全局",
    label: "打开命令面板",
    description: "快速搜索和执行应用操作。",
    input: "key",
    defaultBinding: { alt: false, key: "k", primary: true, shift: false },
  },
  {
    id: "lockApp",
    category: "全局",
    label: "立即锁定应用",
    description: "锁屏已启用时立即锁定应用。",
    input: "key",
    defaultBinding: { alt: false, key: "l", primary: true, shift: true },
  },
  {
    id: "toggleTerminalFullscreen",
    category: "终端",
    label: "终端全屏 / 恢复",
    description: "聚焦当前 pane；分屏布局会在恢复时保持不变。",
    input: "key",
    defaultBinding: { alt: false, key: "Enter", primary: true, shift: true },
  },
  {
    id: "exitFocusMode",
    category: "终端",
    label: "退出终端全屏 / 禅模式",
    description: "优先恢复终端全屏，其次退出禅模式；默认使用主修饰键 + Alt + Enter。",
    input: "key",
    defaultBinding: { alt: true, key: "Enter", primary: true, shift: false },
  },
  {
    id: "increaseTerminalFont",
    category: "终端",
    label: "增大终端字号",
    description: "仅在终端获得焦点时生效。",
    input: "key",
    defaultBinding: { alt: false, key: "=", primary: true, shift: false },
  },
  {
    id: "decreaseTerminalFont",
    category: "终端",
    label: "减小终端字号",
    description: "仅在终端获得焦点时生效。",
    input: "key",
    defaultBinding: { alt: false, key: "-", primary: true, shift: false },
  },
  {
    id: "resetTerminalFont",
    category: "终端",
    label: "重置终端字号",
    description: "恢复为默认字号。",
    input: "key",
    defaultBinding: { alt: false, key: "0", primary: true, shift: false },
  },
  {
    id: "copyTerminalSelection",
    category: "终端",
    label: "复制终端选中内容",
    description: "没有选中内容时会原样发送给 shell。",
    input: "key",
    defaultBinding: { alt: false, key: "c", primary: true, shift: false },
  },
  {
    id: "pasteTerminalClipboard",
    category: "终端",
    label: "粘贴到终端",
    description: "从系统剪贴板粘贴一次内容。",
    input: "key",
    defaultBinding: { alt: false, key: "v", primary: true, shift: false },
  },
  {
    id: "adjustTerminalFontWheel",
    category: "终端",
    label: "滚轮调整终端字号",
    description: "按住组合键并滚动鼠标滚轮。",
    input: "wheel",
    defaultBinding: { alt: false, key: "Wheel", primary: true, shift: false },
  },
  ...([
    ["openSettings", "全局", "打开设置", "打开应用设置。", ",", false, false],
    ["newLocalTerminal", "工作区", "新建本地终端", "在主窗口新建本地 shell。", "t", true, false],
    ["newConnection", "工作区", "新建 SSH 连接", "打开连接配置表单。", "n", true, false],
    ["showConnections", "工作区", "打开连接管理", "显示全部连接。", "m", true, false],
    ["toggleSidebar", "工作区", "显示 / 隐藏侧栏", "切换左侧栏。", "b", true, false],
    ["toggleAssistant", "工作区", "显示 / 隐藏 AI 助手", "切换右侧 AI 助手面板。", "a", true, false],
    ["toggleZenMode", "工作区", "进入 / 退出禅模式", "隐藏界面，保留终端分屏。", "z", true, false],
    ["focusTerminal", "工作区", "聚焦当前终端", "从其他面板返回终端。", "j", true, false],
    ["nextTab", "工作区", "下一个标签", "按标签排列顺序循环切换，包含 SFTP。", "ArrowRight", true, false],
    ["previousTab", "工作区", "上一个标签", "按标签排列顺序循环切换，包含 SFTP。", "ArrowLeft", true, false],
    ["closeTab", "工作区", "关闭当前标签", "关闭整个终端标签或 SFTP，结束对应 SSH 前台任务。", "w", true, false],
    ["splitHorizontal", "分屏", "左右分屏", "在当前面板旁新建同一主机的终端。", "e", true, false],
    ["splitVertical", "分屏", "上下分屏", "在当前面板下方新建同一主机的终端。", "o", true, false],
    ["nextPane", "分屏", "下一个面板", "按面板排列顺序循环聚焦。", "ArrowRight", false, true],
    ["previousPane", "分屏", "上一个面板", "按面板排列顺序反向聚焦。", "ArrowLeft", false, true],
    ["closePane", "分屏", "关闭当前面板", "仅关闭当前终端，结束对应 SSH 前台任务。", "x", true, false],
  ] as const).map(([id, category, label, description, key, shift, alt]): ShortcutDefinition => ({
    id, category, label, description, input: "key",
    defaultBinding: id === "nextTab" || id === "previousTab"
      ? { primary: false, control: true, key, shift, alt }
      : { primary: true, key, shift, alt },
  })),
  ...([
    ["editorNewFile", "新建文本文件", "n", false, false],
    ["editorSave", "保存当前文件", "s", false, false],
    ["editorSaveAll", "保存全部文件", "s", false, true],
    ["editorSaveAs", "文件另存为", "s", true, false],
    ["editorCloseFile", "关闭当前文件", "w", false, false],
    ["editorQuickOpen", "快捷打开文件", "p", false, false],
    ["editorCommands", "编辑器命令面板", "p", true, false],
    ["editorFind", "查找当前文档", "f", false, false],
    ["editorReplace", "替换当前文档", isMacOS ? "f" : "h", false, isMacOS],
    ["editorSearch", "目录内容搜索", "f", true, false],
    ["editorSplitHorizontal", "左右拆分编辑器", "\\", false, false],
    ["editorSplitVertical", "上下拆分编辑器", "\\", false, true],
    ["editorGoToLine", "转到行/列", "g", false, false],
  ] as const).map(([id, label, key, shift, alt]): ShortcutDefinition => ({ id, label, category: "编辑器", description: "仅在当前文本编辑工作台中生效。", input: "key", defaultBinding: { primary: true, key, shift, alt } })),
  ...([
    ["databaseRun", "运行 SQL 选区或当前语句", "Enter", false, false],
    ["databaseRunScript", "运行整个 SQL 脚本", "r", true, false],
    ["databaseCancel", "取消数据库查询", "Escape", false, false],
    ["databaseSaveQuery", "保存 SQL 收藏", "k", true, false],
    ["databaseExplain", "查看执行计划", "p", false, true],
    ["databaseExport", "导出当前已加载结果", "u", true, false],
  ] as const).map(([id, label, key, shift, alt]): ShortcutDefinition => ({ id, label, category: "数据库", description: "仅在当前窗口的 SQL 编辑器或结果区获得焦点时生效，不覆盖普通编辑器与终端输入。", input: "key", defaultBinding: { primary: true, key, shift, alt } })),
];

const definitionById = new Map(SHORTCUT_DEFINITIONS.map((definition) => [definition.id, definition]));

function normalizeKey(value: string): string {
  if (value === " ") return "Space";
  if (value === "Esc") return "Escape";
  // On many layouts Shift+= produces `+`; the original font shortcut accepted
  // both, so keep that compatibility while displaying one compact binding.
  if (value === "+") return "=";
  return value.length === 1 ? value.toLowerCase() : value;
}

function isBinding(value: unknown): value is ShortcutBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ShortcutBinding>;
  return typeof candidate.key === "string" &&
    typeof candidate.primary === "boolean" &&
    typeof candidate.shift === "boolean" &&
    typeof candidate.alt === "boolean" &&
    (candidate.control === undefined || typeof candidate.control === "boolean");
}

function readOverrides(): Partial<Record<ShortcutId, ShortcutBinding>> {
  try {
    const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    const overrides: Partial<Record<ShortcutId, ShortcutBinding>> = {};
    for (const definition of SHORTCUT_DEFINITIONS) {
      const value = (parsed as Record<string, unknown>)[definition.id];
      if (isBinding(value) && (definition.input === "wheel" ? value.key === "Wheel" : value.key !== "Wheel")) {
        overrides[definition.id] = { ...value, key: normalizeKey(value.key) };
      }
    }
    return overrides;
  } catch {
    return {};
  }
}

function writeOverrides(overrides: Partial<Record<ShortcutId, ShortcutBinding>>) {
  localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(overrides));
  if (typeof window !== "undefined") window.dispatchEvent(new Event("dssh:shortcut-bindings-changed"));
}

export function shortcutBindingsSnapshot(): string {
  try { return localStorage.getItem(SHORTCUT_STORAGE_KEY) ?? ""; } catch { return ""; }
}

export function subscribeShortcutBindings(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const stored = (event: StorageEvent) => { if (event.key === SHORTCUT_STORAGE_KEY || event.key === null) listener(); };
  window.addEventListener("storage", stored);
  window.addEventListener("dssh:shortcut-bindings-changed", listener);
  return () => { window.removeEventListener("storage", stored); window.removeEventListener("dssh:shortcut-bindings-changed", listener); };
}

export function getShortcutDefinitions(): readonly ShortcutDefinition[] {
  return SHORTCUT_DEFINITIONS;
}

export function getShortcutBinding(id: ShortcutId): ShortcutBinding {
  return readOverrides()[id] ?? definitionById.get(id)!.defaultBinding;
}

export function getShortcutBindings(): Record<ShortcutId, ShortcutBinding> {
  const overrides = readOverrides();
  return Object.fromEntries(SHORTCUT_DEFINITIONS.map((definition) => [
    definition.id,
    overrides[definition.id] ?? definition.defaultBinding,
  ])) as Record<ShortcutId, ShortcutBinding>;
}

export function setShortcutBinding(id: ShortcutId, binding: ShortcutBinding) {
  const definition = definitionById.get(id);
  if (!definition) return;
  const normalized = { ...binding, key: normalizeKey(binding.key) };
  if (definition.input === "wheel" ? normalized.key !== "Wheel" : normalized.key === "Wheel") {
    return;
  }
  writeOverrides({ ...readOverrides(), [id]: normalized });
}

export function resetShortcutBinding(id: ShortcutId) {
  const overrides = readOverrides();
  delete overrides[id];
  writeOverrides(overrides);
}

export function resetAllShortcutBindings() {
  localStorage.removeItem(SHORTCUT_STORAGE_KEY);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("dssh:shortcut-bindings-changed"));
}

export function findShortcutConflict(
  id: ShortcutId,
  binding: ShortcutBinding,
  bindings = getShortcutBindings(),
): ShortcutDefinition | null {
  const definition = definitionById.get(id);
  if (!definition) return null;
  return SHORTCUT_DEFINITIONS.find((candidate) => {
    if (candidate.id === id || candidate.input !== definition.input) return false;
    const current = bindings[candidate.id];
    const currentModifiers = shortcutModifiers(current);
    const modifiers = shortcutModifiers(binding);
    return current.key === binding.key &&
      currentModifiers.ctrlKey === modifiers.ctrlKey &&
      currentModifiers.metaKey === modifiers.metaKey &&
      current.shift === binding.shift &&
      current.alt === binding.alt;
  }) ?? null;
}

/** The platform's primary modifier: Cmd on macOS, Ctrl elsewhere. */
export function hasPrimaryModifier(event: Pick<KeyboardEvent | WheelEvent, "ctrlKey" | "metaKey">): boolean {
  return isMacOS ? event.metaKey : event.ctrlKey;
}

export function shortcutModifiers(binding: ShortcutBinding): { ctrlKey: boolean; metaKey: boolean } {
  return { ctrlKey: Boolean(binding.control || (!isMacOS && binding.primary)), metaKey: isMacOS && binding.primary };
}

function matchesModifiers(event: Pick<KeyboardEvent | WheelEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">, binding: ShortcutBinding): boolean {
  const modifiers = shortcutModifiers(binding);
  if (event.ctrlKey !== modifiers.ctrlKey || event.metaKey !== modifiers.metaKey || event.altKey !== binding.alt) return false;
  return event.shiftKey === binding.shift || (binding.key === "=" && !binding.shift && event.shiftKey);
}

// A terminal keydown checks many bindings. Read one consistent snapshot for
// the event without caching across user edits or storage changes.
export function shortcutMatcher(event: KeyboardEvent) {
  const overrides = readOverrides();
  return (id: ShortcutId) => matchesKeyBinding(event, id, overrides);
}

export function matchesShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
  return !event.isComposing && matchesKeyBinding(event, id, readOverrides());
}

function matchesKeyBinding(event: KeyboardEvent, id: ShortcutId, overrides: Partial<Record<ShortcutId, ShortcutBinding>>): boolean {
  if (event.isComposing) return false;
  const definition = definitionById.get(id);
  if (!definition || definition.input !== "key") return false;
  const binding = overrides[id] ?? definition.defaultBinding;
  if (!matchesModifiers(event, binding) || normalizeKey(event.key) !== binding.key) return false;
  // A new default must never take an existing customized binding away from
  // its owner, including terminal-only copy/paste/font actions.
  const customOwner = SHORTCUT_DEFINITIONS.find((candidate) => {
    const custom = overrides[candidate.id];
    return candidate.input === "key" && custom &&
      matchesModifiers(event, custom) && normalizeKey(event.key) === custom.key;
  });
  return !customOwner || customOwner.id === id;
}

export function matchesDefaultShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
  const binding = definitionById.get(id)?.defaultBinding;
  return !!binding && !event.isComposing && matchesModifiers(event, binding) && normalizeKey(event.key) === binding.key;
}

export function resolveEditorShortcut(event: KeyboardEvent, available: readonly EditorShortcutId[], context: { blocked?: boolean; editing?: boolean } = {}): EditorShortcutId | null {
  if (context.blocked || event.defaultPrevented || event.isComposing || event.repeat) return null;
  return EDITOR_SHORTCUT_IDS.find((id) => available.includes(id) && matchesShortcut(event, id) &&
    (!context.editing || ((event.ctrlKey || event.metaKey) && ["editorQuickOpen", "editorCommands", "editorSearch"].includes(id)))) ?? null;
}

/** Database bindings are separate from shell and editor dispatch. */
export function resolveDatabaseShortcut(
  event: KeyboardEvent,
  available: readonly DatabaseShortcutId[],
  context: { blocked?: boolean } = {},
): DatabaseShortcutId | null {
  if (context.blocked || event.defaultPrevented || event.isComposing || event.repeat) return null;
  return DATABASE_SHORTCUT_IDS.find((id) => available.includes(id) && matchesShortcut(event, id)) ?? null;
}

export function matchesWheelShortcut(event: WheelEvent, id: ShortcutId): boolean {
  const definition = definitionById.get(id);
  if (!definition || definition.input !== "wheel") return false;
  const binding = readOverrides()[id];
  // Keep Command on macOS, but also accept physical Control with the default
  // wheel binding. An explicit user binding always wins.
  if (!binding && isMacOS && id === "adjustTerminalFontWheel" && event.ctrlKey) {
    return !event.metaKey && !event.altKey && !event.shiftKey;
  }
  return matchesModifiers(event, binding ?? definition.defaultBinding);
}

/** Resolve only actions that the current surface can actually perform. */
export function resolveActionShortcut(
  event: KeyboardEvent,
  available: readonly ActionShortcutId[],
  context: { blocked?: boolean; editing?: boolean } = {},
): ActionShortcutId | null {
  if (context.blocked || event.defaultPrevented || event.isComposing || event.repeat) return null;
  return ACTION_SHORTCUT_IDS.find((id) => {
    if (!available.includes(id) || !matchesShortcut(event, id)) return false;
    // Navigation back to the terminal remains available from the assistant's
    // text box; ordinary typing and editor commands keep their normal meaning.
    return !context.editing || ((event.ctrlKey || event.metaKey) &&
      ["openSettings", "focusTerminal", "toggleSidebar", "toggleAssistant"].includes(id));
  }) ?? null;
}

export function bindingFromKeyboardEvent(event: KeyboardEvent): ShortcutBinding | null {
  const key = normalizeKey(event.key);
  if (["Control", "Meta", "Alt", "Shift"].includes(key)) return null;
  // Meta is not an application modifier on Windows/Linux.
  if (!isMacOS && event.metaKey) return null;
  return {
    alt: event.altKey,
    key,
    primary: hasPrimaryModifier(event),
    ...(isMacOS && event.ctrlKey ? { control: true } : {}),
    shift: event.shiftKey,
  };
}

export function bindingFromWheelEvent(event: WheelEvent): ShortcutBinding {
  return {
    alt: event.altKey,
    key: "Wheel",
    primary: hasPrimaryModifier(event),
    ...(isMacOS && event.ctrlKey ? { control: true } : {}),
    shift: event.shiftKey,
  };
}

function displayKey(key: string): string {
  const arrows: Record<string, string> = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" };
  if (arrows[key]) return arrows[key];
  if (key === "Enter") return isMacOS ? "↵" : "Enter";
  if (key === "Escape") return isMacOS ? "Esc" : "Esc";
  if (key === "Space") return "Space";
  if (key === "Wheel") return "滚轮";
  return key.length === 1 ? key.toUpperCase() : key;
}

export function shortcutDisplayParts(binding: ShortcutBinding): string[] {
  const { ctrlKey, metaKey } = shortcutModifiers(binding);
  const modifiers = [
    ctrlKey ? (isMacOS ? "⌃" : "Ctrl") : "",
    metaKey ? "⌘" : "",
    binding.shift ? (isMacOS ? "⇧" : "Shift") : "",
    binding.alt ? (isMacOS ? "⌥" : "Alt") : "",
  ].filter(Boolean);
  return [...modifiers, displayKey(binding.key)];
}

export function formatShortcut(binding: ShortcutBinding): string {
  const parts = shortcutDisplayParts(binding);
  return isMacOS ? parts.join(" ") : parts.join(" + ");
}

/** Toggles the command palette (⌘K / Ctrl+K by default). */
export function isCommandPaletteShortcut(event: KeyboardEvent): boolean {
  return matchesShortcut(event, "commandPalette");
}

/** Locks the app immediately (⌘⇧L / Ctrl+Shift+L by default). */
export function isLockAppShortcut(event: KeyboardEvent): boolean {
  return matchesShortcut(event, "lockApp");
}

/** Focuses the current terminal pane (⌘⇧↵ / Ctrl+Shift+Enter by default). */
export function isTerminalFullscreenShortcut(event: KeyboardEvent): boolean {
  return matchesShortcut(event, "toggleTerminalFullscreen");
}

export function isFocusModeExitShortcut(event: KeyboardEvent): boolean {
  return matchesShortcut(event, "exitFocusMode");
}

/**
 * True when the key is an app-level shortcut that the terminal must not consume.
 * xterm's custom key handler should return `false` for these so they bubble up.
 */
export function isAppShortcut(event: KeyboardEvent, matches = shortcutMatcher(event)): boolean {
  return matches("commandPalette") ||
    matches("lockApp") ||
    matches("toggleTerminalFullscreen") ||
    matches("exitFocusMode") ||
    ACTION_SHORTCUT_IDS.some(matches);
}

/** Terminal key handlers must leave database bindings to the SQL pane. */
export function isDatabaseShortcut(event: KeyboardEvent): boolean {
  return DATABASE_SHORTCUT_IDS.some((id) => matchesShortcut(event, id));
}
