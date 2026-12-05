import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { SftpEntry } from "../services/sftpService";
import { EditorFileProvider } from "./fileProvider";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/Button";
import { isWindowsLocalPath } from "../sftp/browserPaths";
import { editorBaseName, editorCreateNameError, editorCreationParent, editorPathBreadcrumbs, editorWithinRoot } from "./editorPaths";
import { FileEntryIcon } from "../sftp/FileEntryIcon";
import type { EditorMenuAnchor } from "./EditorContextMenu";
import { IconButton } from "../ui/IconButton";
import { EditorRefreshButton } from "./EditorRefreshButton";

interface Directory { entries?: SftpEntry[]; loading?: boolean; showLoading?: boolean; error?: string; truncated?: boolean }
interface InlineCreate { kind: "createFile" | "createDirectory"; parentPath: string; name: string; busy: boolean; error?: string }
interface InlineRename { path: string; parentPath: string; originalName: string; name: string; directory: boolean; busy: boolean; error?: string }
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function editorSortedEntries(entries: SftpEntry[], showHidden: boolean) {
  return entries.filter((entry) => showHidden || !entry.name.startsWith(".")).sort((a, b) => Number(b.isDir) - Number(a.isDir) || natural.compare(a.name, b.name));
}
export interface EditorFileTreeHandle {
  reveal(path: string, options?: { focus?: boolean }): Promise<void>;
  beginCreate(kind: InlineCreate["kind"], parentPath: string): void;
  beginRename(path: string, name: string, directory: boolean): void;
}
interface TreeProps {
  ref?: Ref<EditorFileTreeHandle>;
  provider: EditorFileProvider;
  refreshRevision?: number;
  activePath: string | null;
  onOpen(path: string, fixed: boolean): void;
  onOpenFolder?(): void;
  onSearch?(): void;
  onSetRoot?(path: string): void;
  onSelect?: (entries: SftpEntry[]) => void;
  enabled?: boolean;
  onContextMenu?(entries: SftpEntry[], anchor: EditorMenuAnchor, target?: SftpEntry): void;
  create?(kind: InlineCreate["kind"], parentPath: string, name: string): Promise<{ ok: boolean; message?: string }>;
  rename?(path: string, name: string): Promise<{ ok: boolean; message?: string }>;
}

export function EditorFileTree({ provider, activePath, onOpen, onOpenFolder, onSearch, onSetRoot, onSelect, refreshRevision = 0, ref, enabled = true, onContextMenu, create, rename }: TreeProps) {
  const root = provider.workspace.rootPath;
  const [directories, setDirectories] = useState<Record<string, Directory>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(root ? [root] : []));
  const [showHidden, setShowHidden] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const pendingReveal = useRef<{ path: string; focus: boolean } | null>(null);
  const revealGeneration = useRef(0);
  const autoRevealed = useRef<{ provider: EditorFileProvider; path: string | null } | null>(null);
  const anchor = useRef<string | null>(null);
  const requestSequence = useRef(0);
  const requests = useRef(new Map<string, number>());
  const loadingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const alive = useRef(true);
  const tree = useRef<HTMLDivElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const rootPathScroll = useRef<HTMLOListElement>(null);
  const refreshGeneration = useRef(0);
  const [viewport, setViewport] = useState({ top: 0, height: 400 });
  const [inlineCreate, setInlineCreate] = useState<InlineCreate | null>(null);
  const [inlineRename, setInlineRename] = useState<InlineRename | null>(null);
  const selectedPaths = useMemo(() => new Set(selection), [selection]);
  const rootBreadcrumbs = useMemo(() => root ? editorPathBreadcrumbs(provider.workspace.source, root) : [], [provider.workspace.source, root]);
  useEffect(() => {
    const element = tree.current; if (!element) return;
    const observer = new ResizeObserver(() => setViewport((current) => ({ ...current, height: element.clientHeight })));
    observer.observe(element); return () => observer.disconnect();
  }, [root]);

  async function load(path: string) {
    const version = ++requestSequence.current;
    requests.current.set(path, version);
    clearTimeout(loadingTimers.current.get(path));
    setDirectories((current) => ({ ...current, [path]: { ...current[path], loading: true, showLoading: false, error: undefined } }));
    const timer = setTimeout(() => {
      if (alive.current && requests.current.get(path) === version) setDirectories((current) => {
        const directory = current[path];
        return directory?.loading && !directory.entries
          ? { ...current, [path]: { ...directory, showLoading: true } } : current;
      });
    }, 200);
    loadingTimers.current.set(path, timer);
    try {
      const listing = await provider.list(path);
      if (alive.current && requests.current.get(path) === version) setDirectories((current) => {
        const entries = listing.entries.slice(0, 10_000);
        let count = entries.length; let characters = path.length + entries.reduce((size, entry) => size + entry.path.length + entry.name.length, 0);
        for (const [key, directory] of Object.entries(current)) if (key !== path) { count += directory.entries?.length ?? 0; characters += key.length + (directory.entries?.reduce((size, entry) => size + entry.path.length + entry.name.length, 0) ?? 0); }
        if (count > 50_000 || characters > 8 * 1024 * 1024) return { ...current, [path]: { ...current[path], loading: false, error: "文件树缓存达到上限，请关闭不需要的目录或打开较小的工作区。" } };
        return { ...current, [path]: { entries, truncated: listing.truncated || listing.entries.length > entries.length } };
      });
    } catch (error) {
      if (alive.current && requests.current.get(path) === version) setDirectories((current) => ({ ...current, [path]: { ...current[path], loading: false, error: error instanceof Error ? error.message : "读取目录失败。" } }));
    } finally {
      clearTimeout(timer);
      if (loadingTimers.current.get(path) === timer) loadingTimers.current.delete(path);
    }
  }
  useEffect(() => {
    alive.current = true;
    setInlineCreate(null);
    setInlineRename(null);
    setRefreshing(false);
    if (root) void load(root);
    return () => { alive.current = false; for (const timer of loadingTimers.current.values()) clearTimeout(timer); loadingTimers.current.clear(); requests.current.clear(); ++refreshGeneration.current; ++revealGeneration.current; };
  }, [provider, root]);
  useEffect(() => {
    if (!enabled && !inlineCreate?.busy && !inlineRename?.busy) { setInlineCreate(null); setInlineRename(null); }
  }, [enabled, inlineCreate?.busy, inlineRename?.busy]);
  useEffect(() => {
    if (!inlineCreate) return;
    const frame = requestAnimationFrame(() => {
      createInput.current?.focus({ preventScroll: true });
      createInput.current?.select();
      createInput.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineCreate?.kind, inlineCreate?.parentPath]);
  useEffect(() => {
    if (!inlineRename) return;
    const frame = requestAnimationFrame(() => {
      const input = renameInput.current; if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
      const extension = inlineRename.directory ? -1 : inlineRename.originalName.lastIndexOf(".");
      if (extension > 0) input.setSelectionRange(0, extension);
      input.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineRename?.path]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => { if (rootPathScroll.current) rootPathScroll.current.scrollLeft = rootPathScroll.current.scrollWidth; });
    return () => cancelAnimationFrame(frame);
  }, [root]);

  async function refreshTree() {
    const generation = ++refreshGeneration.current;
    setRefreshing(true);
    // Evict collapsed directories so refreshing can recover cache capacity.
    setDirectories((current) => Object.fromEntries(Object.entries(current).filter(([path]) => path === root || expanded.has(path))));
    try {
      for (const path of new Set(root ? [root, ...expanded] : [])) { if (!alive.current || generation !== refreshGeneration.current) return; await load(path); }
    } finally {
      if (alive.current && generation === refreshGeneration.current) setRefreshing(false);
    }
  }
  useEffect(() => { if (refreshRevision && root) void refreshTree(); }, [refreshRevision]);

  const rows = useMemo(() => {
    const result: Array<{ entry: SftpEntry; depth: number; parent: string }> = [];
    const visit = (parent: string, depth: number) => {
      for (const entry of editorSortedEntries(directories[parent]?.entries ?? [], showHidden)) {
        result.push({ entry, depth, parent });
        if (depth < 64 && entry.isDir && !entry.isSymlink && expanded.has(entry.path)) visit(entry.path, depth + 1);
      }
    };
    if (root) visit(root, 1);
    return result;
  }, [directories, expanded, showHidden, root]);

  const inlineRoot = Boolean(inlineCreate && inlineCreate.parentPath === root);
  const inlineIndex = inlineCreate && !inlineRoot ? rows.findIndex(({ entry }) => entry.path === inlineCreate.parentPath) : -1;
  const inlineHeight = inlineCreate ? 28 + (inlineCreate.error ? 24 : 0) : 0;
  const inlineVisible = Boolean(inlineCreate && (inlineRoot || inlineIndex >= 0));
  const inlineRenameIndex = inlineRename ? rows.findIndex(({ entry }) => entry.path === inlineRename.path) : -1;
  const inlineRenameHeight = inlineRename ? 28 + (inlineRename.error ? 24 : 0) : 0;
  const inlineRenameVisible = Boolean(inlineRename && inlineRenameIndex >= 0);
  const offsets = useMemo(() => {
    const values = [inlineVisible && inlineRoot ? inlineHeight : 0];
    for (const [index, { entry }] of rows.entries()) {
      const directory = expanded.has(entry.path) ? directories[entry.path] : undefined;
      const rowHeight = inlineRenameVisible && inlineRenameIndex === index ? inlineRenameHeight : 28;
      values.push(values[values.length - 1] + rowHeight + (inlineVisible && inlineIndex === index ? inlineHeight : 0) + (directory?.loading && directory.showLoading ? 28 : 0) + (directory?.error ? 64 : 0) + (directory?.truncated ? 44 : 0));
    }
    return values;
  }, [rows, directories, expanded, inlineHeight, inlineIndex, inlineRoot, inlineRenameHeight, inlineRenameIndex, inlineRenameVisible, inlineVisible]);
  function atOffset(offset: number) {
    let start = 0; let end = rows.length;
    while (start < end) { const middle = (start + end) >>> 1; if (offsets[middle + 1] < offset) start = middle + 1; else end = middle; }
    return start;
  }
  const start = Math.max(0, atOffset(viewport.top) - 8);
  const end = Math.min(rows.length, atOffset(viewport.top + viewport.height) + 9);
  const focusedIndex = rows.findIndex(({ entry }) => entry.path === focused);

  useEffect(() => {
    const visible = new Set(rows.map(({ entry }) => entry.path));
    setSelection((current) => current.some((path) => !visible.has(path)) ? current.filter((path) => visible.has(path)) : current);
    if (focused && !visible.has(focused)) setFocused(rows[0]?.entry.path ?? null);
    const target = pendingReveal.current;
    if (target && visible.has(target.path)) { pendingReveal.current = null; setSelection([target.path]); focus(target.path, target.focus); }
  }, [rows]);
  useEffect(() => { onSelect?.(rows.filter(({ entry }) => selectedPaths.has(entry.path)).map(({ entry }) => entry)); }, [selection, rows, onSelect]);
  useEffect(() => {
    if (inlineCreate && !inlineRoot && inlineIndex < 0) setInlineCreate(null);
  }, [inlineCreate, inlineIndex, inlineRoot]);
  useEffect(() => {
    if (inlineRename && !inlineRenameVisible && !inlineRename.busy) setInlineRename(null);
  }, [inlineRename, inlineRenameVisible]);

  function toggle(entry: SftpEntry) {
    if (!entry.isDir || entry.isSymlink) return;
    if (!expanded.has(entry.path) && (rows.find((row) => row.entry.path === entry.path)?.depth ?? 0) >= 64) { setDirectories((current) => ({ ...current, [entry.path]: { ...current[entry.path], error: "文件树最多展开 64 层，请将此目录作为新工作区打开。" } })); setExpanded((current) => new Set([...current, entry.path])); return; }
    const closing = expanded.has(entry.path);
    if (closing) {
      const separator = provider.workspace.source.kind === "local" && isWindowsLocalPath(entry.path) ? "\\" : "/";
      for (const path of requests.current.keys()) if (path === entry.path || path.startsWith(`${entry.path}${separator}`)) requests.current.set(path, (requests.current.get(path) ?? 0) + 1);
      setDirectories((current) => Object.fromEntries(Object.entries(current).filter(([path]) => path !== entry.path && !path.startsWith(`${entry.path}${separator}`))));
    }
    setExpanded((current) => { const next = new Set(current); if (next.has(entry.path)) { const separator = provider.workspace.source.kind === "local" && isWindowsLocalPath(entry.path) ? "\\" : "/"; for (const path of next) if (path === entry.path || path.startsWith(`${entry.path}${separator}`)) next.delete(path); } else next.add(entry.path); return next; });
    if (!closing && !directories[entry.path]?.entries && !directories[entry.path]?.loading) void load(entry.path);
  }
  function select(path: string, multiple = false, range = false) {
    const visible = rows.map(({ entry }) => entry.path);
    setSelection((current) => {
      const start = anchor.current ? visible.indexOf(anchor.current) : -1; const end = visible.indexOf(path);
      if (range && start >= 0 && end >= 0) return visible.slice(Math.min(start, end), Math.max(start, end) + 1);
      if (multiple) return current.includes(path) ? current.filter((id) => id !== path) : [...current, path];
      return [path];
    });
    if (!range) anchor.current = path;
    setFocused(path);
  }
  function focus(path: string, takeFocus = true) {
    setFocused(path);
    const index = rows.findIndex(({ entry }) => entry.path === path); const element = tree.current;
    if (index >= 0 && element) {
      const top = offsets[index]; const bottom = offsets[index + 1];
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
      setViewport((current) => ({ ...current, top: element.scrollTop }));
    }
    if (!takeFocus) return;
    requestAnimationFrame(() => {
      const element = Array.from(tree.current?.querySelectorAll<HTMLElement>("[data-path]") ?? []).find((item) => item.dataset.path === path);
      element?.focus(); element?.scrollIntoView({ block: "nearest" });
    });
  }
  function context(entries: SftpEntry[], target: HTMLElement, x: number, y: number, contextTarget?: SftpEntry) {
    if (!enabled || !onContextMenu) return;
    if (!entries.length) setSelection([]);
    else if (!selectedPaths.has(entries[0].path)) { select(entries[0].path); }
    onContextMenu(entries, { x, y, target }, contextTarget);
  }
  function contextEntries(entry: SftpEntry) { return selectedPaths.has(entry.path) ? rows.filter((row) => selectedPaths.has(row.entry.path)).map((row) => row.entry) : [entry]; }
  function beginCreate(kind: InlineCreate["kind"], parentPath: string) {
    if (!enabled || !root || !editorWithinRoot(provider.workspace.source, parentPath, root)) return;
    setNotice(null);
    setInlineRename(null);
    setInlineCreate({ kind, parentPath, name: "", busy: false });
    setExpanded((current) => new Set([...current, parentPath]));
    if (parentPath !== root) {
      focus(parentPath);
      if (!directories[parentPath]?.entries && !directories[parentPath]?.loading) void load(parentPath);
    }
  }
  function beginRename(path: string, name: string, directory: boolean) {
    if (!enabled || !root) return;
    const row = rows.find((item) => item.entry.path === path);
    if (!row) return;
    setNotice(null);
    setInlineCreate(null);
    setSelection([path]);
    setFocused(path);
    setInlineRename({ path, parentPath: row.parent, originalName: name, name, directory, busy: false });
    focus(path);
  }
  function restoreCreateFocus(parentPath: string) {
    requestAnimationFrame(() => {
      if (parentPath === root) tree.current?.focus();
      else focus(parentPath);
    });
  }
  function restoreRenameFocus(path: string) {
    requestAnimationFrame(() => focus(path));
  }
  async function submitCreate() {
    const current = inlineCreate;
    if (!current || current.busy) return;
    const name = current.name.trim();
    const error = editorCreateNameError(name);
    if (error) {
      setInlineCreate({ ...current, name, error });
      requestAnimationFrame(() => createInput.current?.focus({ preventScroll: true }));
      return;
    }
    if (!create) {
      setInlineCreate({ ...current, name, error: "文件创建服务不可用。" });
      requestAnimationFrame(() => createInput.current?.focus({ preventScroll: true }));
      return;
    }
    setInlineCreate({ ...current, name, busy: true });
    const result = await create(current.kind, current.parentPath, name);
    if (!alive.current) return;
    if (result.ok) {
      setInlineCreate(null);
      tree.current?.focus();
      return;
    }
    const message = result.message ?? "新建项目失败。";
    setInlineCreate((latest) => latest && latest.kind === current.kind && latest.parentPath === current.parentPath
      ? { ...latest, name, busy: false, error: message }
      : latest);
    requestAnimationFrame(() => {
      createInput.current?.focus({ preventScroll: true });
      createInput.current?.setSelectionRange(name.length, name.length);
    });
  }
  function createKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void submitCreate();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!inlineCreate?.busy) {
        const parentPath = inlineCreate?.parentPath;
        setInlineCreate(null);
        if (parentPath) restoreCreateFocus(parentPath);
      }
    }
  }
  async function submitRename() {
    const current = inlineRename;
    if (!current || current.busy) return;
    const name = current.name.trim();
    const error = editorCreateNameError(name);
    if (error) {
      setInlineRename({ ...current, name, error });
      requestAnimationFrame(() => renameInput.current?.focus({ preventScroll: true }));
      return;
    }
    if (name === current.originalName) {
      setInlineRename(null);
      restoreRenameFocus(current.path);
      return;
    }
    if (!rename) {
      setInlineRename({ ...current, name, error: "重命名服务不可用。" });
      requestAnimationFrame(() => renameInput.current?.focus({ preventScroll: true }));
      return;
    }
    setInlineRename({ ...current, name, busy: true });
    const result = await rename(current.path, name);
    if (!alive.current) return;
    if (result.ok) {
      setInlineRename(null);
      return;
    }
    const message = result.message ?? "重命名失败。";
    setInlineRename((latest) => latest?.path === current.path ? { ...latest, name, busy: false, error: message } : latest);
    requestAnimationFrame(() => {
      renameInput.current?.focus({ preventScroll: true });
      renameInput.current?.setSelectionRange(name.length, name.length);
    });
  }
  function renameKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void submitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!inlineRename?.busy) {
        const path = inlineRename?.path;
        setInlineRename(null);
        if (path) restoreRenameFocus(path);
      }
    }
  }
  function key(event: KeyboardEvent, index: number) {
    const row = rows[index]; if (!row) return;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault(); event.stopPropagation(); const target = event.currentTarget as HTMLElement; const bounds = target.getBoundingClientRect();
      context(contextEntries(row.entry), target, bounds.left + 20, bounds.bottom, row.entry); return;
    }
    const next = event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : event.key === "ArrowUp" ? Math.max(0, index - 1) : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); select(rows[next].entry.path, false, event.shiftKey); focus(rows[next].entry.path); }
    else if (event.key === "ArrowRight") {
      event.preventDefault(); if (!expanded.has(row.entry.path)) toggle(row.entry); else if (rows[index + 1]?.parent === row.entry.path) focus(rows[index + 1].entry.path);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault(); if (expanded.has(row.entry.path)) toggle(row.entry); else if (row.parent !== root) focus(row.parent);
    } else if (event.key === "F2") { event.preventDefault(); beginRename(row.entry.path, row.entry.name, row.entry.isDir); }
    else if (event.key === "Enter") { event.preventDefault(); if (row.entry.isDir) toggle(row.entry); else onOpen(row.entry.path, true); }
    else if (event.key === " ") { event.preventDefault(); select(row.entry.path, event.ctrlKey || event.metaKey, event.shiftKey); }
  }

  async function reveal(path: string, options?: { focus?: boolean }) {
    if (!root) return;
    const focusRequested = options?.focus !== false;
    const generation = ++revealGeneration.current;
    const windows = provider.workspace.source.kind === "local" && isWindowsLocalPath(root);
    const normalize = (value: string) => (windows ? value.replace(/\\/g, "/") : value).replace(/\/$/, "");
    const normalizedRoot = normalize(root); const normalizedPath = normalize(path);
    if (normalizedPath !== normalizedRoot && !normalizedPath.startsWith(`${normalizedRoot}/`)) return;
    const parts = normalizedPath.slice(normalizedRoot.length).split("/").filter(Boolean);
    if (parts.length > 64) { setNotice("路径超过文件树的 64 层展开上限，请打开较小的工作区。"); return; }
    setNotice(null);
    // Revealing an explicitly opened hidden path also makes it visible in the tree.
    if (parts.some((part) => part.startsWith("."))) setShowHidden(true);
    pendingReveal.current = { path, focus: focusRequested };
    let parent = root;
    setExpanded((current) => new Set([...current, root]));
    await load(root);
    for (const part of parts.slice(0, -1)) {
      if (!alive.current || generation !== revealGeneration.current) return;
      parent = `${parent.replace(windows ? /[\\/]$/ : /\/$/, "")}${windows ? "\\" : "/"}${part}`;
      const expandedPath = parent;
      setExpanded((current) => new Set([...current, expandedPath]));
      await load(parent);
    }
    if (alive.current && generation === revealGeneration.current) {
      if (!parts.length) { pendingReveal.current = null; if (focusRequested) tree.current?.focus(); }
      else if (rows.some(({ entry }) => entry.path === path)) { pendingReveal.current = null; select(path); focus(path, focusRequested); }
    }
  }
  useImperativeHandle(ref, () => ({ reveal, beginCreate, beginRename }));

  useEffect(() => {
    if (!enabled || (autoRevealed.current?.provider === provider && autoRevealed.current.path === activePath)) return;
    autoRevealed.current = { provider, path: activePath };
    if (activePath) void reveal(activePath, { focus: false });
    return () => { ++revealGeneration.current; pendingReveal.current = null; };
  }, [activePath, enabled, provider, root]);

  function inlineCreateRow(depth: number) {
    if (!inlineCreate) return null;
    const file = inlineCreate.kind === "createFile";
    return <div className={`editor-tree-create${file ? "" : " editor-tree-create--directory"}${inlineCreate.error ? " has-error" : ""}`} style={{ paddingLeft: depth * 14 }} role="treeitem" aria-level={depth} aria-busy={inlineCreate.busy}>
      <div className="editor-tree-create__line">
        <span className="editor-tree-row__twist" aria-hidden="true">{file ? <Icon name="file" width="16" height="16" /> : <Icon name="chevron-right" width="14" height="14" />}</span>
        <div className={`editor-tree-create__field${inlineCreate.error ? " is-invalid" : ""}`}>
          <input ref={createInput} value={inlineCreate.name} disabled={inlineCreate.busy} aria-label={file ? "新文件名" : "新文件夹名"}
            aria-invalid={Boolean(inlineCreate.error)} aria-describedby={inlineCreate.error ? "editor-inline-create-error" : undefined}
            placeholder={file ? "文件名" : "文件夹名"} autoComplete="off" spellCheck={false}
            onChange={(event) => setInlineCreate((current) => current ? { ...current, name: event.target.value, error: undefined } : current)}
            onKeyDown={createKey} />
          {inlineCreate.busy ? <Icon name="refreshCw" width="14" height="14" aria-hidden="true" className="editor-tree-create__busy" /> : null}
        </div>
      </div>
      {inlineCreate.error ? <div className="editor-tree-create__error" id="editor-inline-create-error" role="alert" title={inlineCreate.error}>{inlineCreate.error}</div> : null}
    </div>;
  }
  function inlineRenameRow(entry: SftpEntry, depth: number) {
    if (!inlineRename) return null;
    return <div className={`editor-tree-create editor-tree-rename${entry.isDir ? " editor-tree-create--directory" : ""}${inlineRename.error ? " has-error" : ""}`} style={{ paddingLeft: depth * 14 }} role="treeitem" aria-level={depth} aria-selected="true" aria-busy={inlineRename.busy}>
      <div className="editor-tree-create__line">
        <span className="editor-tree-row__twist" aria-hidden="true">{entry.isDir ? (!entry.isSymlink ? <Icon name={expanded.has(entry.path) ? "chevron-down" : "chevron-right"} width="14" height="14" /> : null) : <FileEntryIcon name={entry.name} symlink={entry.isSymlink} />}</span>
        <div className={`editor-tree-create__field${inlineRename.error ? " is-invalid" : ""}`}>
          <input ref={renameInput} value={inlineRename.name} disabled={inlineRename.busy} aria-label={entry.isDir ? "重命名文件夹" : "重命名文件"}
            aria-invalid={Boolean(inlineRename.error)} aria-describedby={inlineRename.error ? "editor-inline-rename-error" : undefined}
            autoComplete="off" spellCheck={false}
            onChange={(event) => setInlineRename((current) => current ? { ...current, name: event.target.value, error: undefined } : current)}
            onKeyDown={renameKey} />
          {inlineRename.busy ? <Icon name="refreshCw" width="14" height="14" aria-hidden="true" className="editor-tree-create__busy" /> : null}
        </div>
      </div>
      {inlineRename.error ? <div className="editor-tree-create__error" id="editor-inline-rename-error" role="alert" title={inlineRename.error}>{inlineRename.error}</div> : null}
    </div>;
  }

  if (!root) return <div className="editor-empty">打开文件夹以浏览文件。</div>;
  return <aside className="editor-explorer" aria-label="资源管理器">
    <header className="editor-explorer__header" title={root} role="group" aria-label="项目根目录" tabIndex={0} onKeyDown={(event) => {
      if (event.target === event.currentTarget && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); context([], event.currentTarget, bounds.left + 20, bounds.bottom); }
    }} onContextMenu={(event) => { event.preventDefault(); context([], tree.current ?? event.currentTarget, event.clientX, event.clientY); }}><strong title={root}>{editorBaseName(provider.workspace.source, root)}</strong>
      <span className="editor-explorer__actions" role="group" aria-label="新建项目">
        <IconButton label="新建文件" disabled={!enabled} onClick={() => { const parent = editorCreationParent(root, rows.filter((row) => selectedPaths.has(row.entry.path)).map((row) => row.entry)); if (parent) beginCreate("createFile", parent); }}><Icon name="fileAdd" width="16" height="16" /></IconButton>
        <IconButton label="新建文件夹" disabled={!enabled} onClick={() => { const parent = editorCreationParent(root, rows.filter((row) => selectedPaths.has(row.entry.path)).map((row) => row.entry)); if (parent) beginCreate("createDirectory", parent); }}><Icon name="folderAdd" width="16" height="16" /></IconButton>
      </span>
      {onOpenFolder ? <span className="editor-explorer__actions" role="group" aria-label="文件范围">
        <IconButton label="仅显示其他目录" disabled={!enabled} onClick={onOpenFolder}><Icon name="folderOpen" width="16" height="16" /></IconButton>
      </span> : null}
      <span className="editor-explorer__actions" role="group" aria-label="文件树视图">
        <IconButton label="显示隐藏文件" disabled={!enabled} active={showHidden} onClick={() => setShowHidden((value) => !value)} aria-pressed={showHidden}><Icon name={showHidden ? "eye" : "eyeOff"} width="16" height="16" /></IconButton>
        <IconButton label="定位活动文件" disabled={!enabled || !activePath} onClick={() => activePath && void reveal(activePath)}><Icon name="locate" width="16" height="16" /></IconButton>
        <EditorRefreshButton label="刷新文件树" busy={refreshing} disabled={!enabled} onRefresh={() => void refreshTree()} />
      </span>
    </header>
    <nav className="editor-explorer__root-path" aria-label="项目根目录路径" title={root}>
      <Icon name="folderOpen" width="14" height="14" aria-hidden="true" />
      <ol className="editor-explorer__root-path-list" ref={rootPathScroll}>
        {rootBreadcrumbs.map((item, index) => {
          const current = index === rootBreadcrumbs.length - 1;
          return <li key={item.path}>
            {index > 0 ? <Icon name="chevron-right" width="11" height="11" aria-hidden="true" /> : null}
            {current ? <span aria-current="page" title={item.path}>{item.label}</span> : <button type="button" disabled={!enabled || !onSetRoot} title={`将 ${item.path} 设置为根目录`} onClick={() => onSetRoot?.(item.path)}>{item.label}</button>}
          </li>;
        })}
      </ol>
      {onSearch ? <IconButton className="editor-explorer__search" label="搜索文件" disabled={!enabled} onClick={onSearch}><Icon name="search" width="14" height="14" /></IconButton> : null}
    </nav>
    {notice ? <div className="editor-tree-limit" role="alert">{notice}<IconButton label="关闭文件树提示" onClick={() => setNotice(null)}><Icon name="close" /></IconButton></div> : null}
    {directories[root]?.truncated ? <div className="editor-tree-limit" role="status">目录项目过多，仅显示前 10,000 项。可打开较小目录或使用目录搜索。</div> : null}
    {directories[root]?.loading && directories[root]?.showLoading && !directories[root]?.entries ? <p role="status">正在加载目录…</p> : null}
    {directories[root]?.error ? <div className="editor-tree-limit" role="alert">{directories[root].error}<Button variant="ghost" onClick={() => void load(root)}>重试</Button></div> : null}
    <div onContextMenu={(event) => { event.preventDefault(); context([], event.currentTarget, event.clientX, event.clientY); }} onKeyDown={(event) => {
      if (event.target === event.currentTarget && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) { event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect(); context([], event.currentTarget, bounds.left + 20, bounds.top + 20); }
    }} onScroll={(event) => { const top = event.currentTarget.scrollTop; setViewport((current) => ({ ...current, top })); }} className="editor-explorer__tree" role="tree" aria-label="文件树" aria-multiselectable="true" tabIndex={rows.length ? -1 : 0} ref={tree}>
      {<div style={{ height: offsets[offsets.length - 1], position: "relative" }}>{inlineVisible && inlineRoot ? <div style={{ position: "absolute", top: 0, width: "100%" }}>{inlineCreateRow(1)}</div> : null}{rows.slice(start, end).map(({ entry, depth }, visibleIndex) => { const index = start + visibleIndex; return <div key={entry.path} style={{ position: "absolute", top: offsets[index], width: "100%" }}>
        {depth > 1 ? <span aria-hidden="true" className="editor-tree-guides" style={{ width: (depth - 1) * 14 }} /> : null}
        {inlineRenameVisible && inlineRenameIndex === index ? inlineRenameRow(entry, depth) : <div role="treeitem" aria-level={depth} aria-selected={selectedPaths.has(entry.path)} aria-expanded={entry.isDir && !entry.isSymlink ? expanded.has(entry.path) : undefined}
          className={`editor-tree-row${entry.isDir ? " editor-tree-row--directory" : ""}${selectedPaths.has(entry.path) ? " is-selected" : ""}`} data-path={entry.path} style={{ paddingLeft: depth * 14 }}
          tabIndex={focused === entry.path || ((focusedIndex < start || focusedIndex >= end) && index === start) ? 0 : -1}
          onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); context(contextEntries(entry), event.currentTarget, event.clientX, event.clientY, entry); }}
          onKeyDown={(event) => key(event, index)} onFocus={() => setFocused(entry.path)}
          onClick={(event) => { select(entry.path, event.ctrlKey || event.metaKey, event.shiftKey); if (entry.isDir) toggle(entry); else if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onOpen(entry.path, false); }}
          onDoubleClick={() => { if (!entry.isDir) onOpen(entry.path, true); }} title={entry.path}>
          <span className="editor-tree-row__twist" aria-hidden="true">{entry.isDir ? (!entry.isSymlink ? <Icon name={expanded.has(entry.path) ? "chevron-down" : "chevron-right"} width="14" height="14" /> : null) : <FileEntryIcon name={entry.name} symlink={entry.isSymlink} />}</span>
          <span>{entry.name}{entry.isSymlink ? " ↗" : ""}</span>
        </div>}
        {inlineVisible && inlineIndex === index ? inlineCreateRow(depth + 1) : null}
        {expanded.has(entry.path) && directories[entry.path]?.loading && directories[entry.path]?.showLoading ? <div className="editor-tree-feedback" style={{ height: 28 }} role="status">正在加载…</div> : null}
        {expanded.has(entry.path) && directories[entry.path]?.error ? <div className="editor-tree-feedback" style={{ height: 64, overflow: "auto" }} role="alert">{directories[entry.path].error}<Button variant="ghost" onClick={() => void load(entry.path)}>重试</Button></div> : null}
        {expanded.has(entry.path) && directories[entry.path]?.truncated ? <div className="editor-tree-limit" style={{ height: 44, overflow: "auto" }} role="status">此目录仅显示前 10,000 项，可打开较小目录或使用目录搜索。</div> : null}
      </div>; })}</div>}
      {!directories[root]?.loading && !directories[root]?.error && rows.length === 0 && !inlineVisible ? <p className="editor-empty">目录为空</p> : null}
    </div>
  </aside>;
}
