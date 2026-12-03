export const workspaceTabWidthStorageKey = "dssh.workspace.tabWidth";
export const WORKSPACE_TAB_WIDTH_DEFAULT = 150;
export const WORKSPACE_TAB_WIDTH_MIN = 120;
export const WORKSPACE_TAB_WIDTH_MAX = 320;

export function normalizeWorkspaceTabWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return WORKSPACE_TAB_WIDTH_DEFAULT;
  return Math.min(WORKSPACE_TAB_WIDTH_MAX, Math.max(WORKSPACE_TAB_WIDTH_MIN, Math.round(value)));
}

function readWidth(): number {
  try {
    const raw = localStorage.getItem(workspaceTabWidthStorageKey);
    return raw === null || raw.trim() === "" ? WORKSPACE_TAB_WIDTH_DEFAULT : normalizeWorkspaceTabWidth(Number(raw));
  } catch {
    return WORKSPACE_TAB_WIDTH_DEFAULT;
  }
}

let width = readWidth();
const listeners = new Set<() => void>();
function publish(next: number) {
  if (next === width) return;
  width = next;
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (event.key === workspaceTabWidthStorageKey || event.key === null) publish(readWidth());
  });
}

export function getWorkspaceTabWidth() { return width; }
export function subscribeWorkspaceTabWidth(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setWorkspaceTabWidth(value: number) {
  const next = normalizeWorkspaceTabWidth(value);
  try {
    localStorage.setItem(workspaceTabWidthStorageKey, String(next));
  } catch {
    throw new Error("保存标签宽度失败，请检查可用存储空间。");
  }
  publish(next);
}
