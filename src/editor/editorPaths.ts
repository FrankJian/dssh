import type { EditorWorkspace, FileSource } from "../models/editor.ts";
import { isWindowsLocalPath, localParent, remoteParent } from "../sftp/browserPaths.ts";
type CreationEntry = { path: string; isDir: boolean; isSymlink: boolean };
export interface EditorPathBreadcrumb { path: string; label: string }
export function editorBaseName(source: FileSource, path: string): string {
  return path.split(source.kind === "local" && isWindowsLocalPath(path) ? /[\\/]/ : /\//).filter(Boolean).pop() || path;
}
export function editorParentPath(source: FileSource, path: string): string { return (source.kind === "local" ? localParent : remoteParent)(path); }
export function editorWithinRoot(source: FileSource, path: string, root: string): boolean {
  const windows = source.kind === "local" && isWindowsLocalPath(root);
  const normalize = (value: string) => (windows ? value.replace(/\//g, "\\") : value).replace(windows ? /\\+$/ : /\/+$/, "");
  const parent = normalize(root); const candidate = normalize(path);
  return candidate === parent || candidate.startsWith(`${parent}${windows ? "\\" : "/"}`);
}

export function editorCreateNameError(name: string): string | null {
  const value = name.trim();
  if (!value) return "请输入名称。";
  if (value === "." || value === "..") return "名称不能为 . 或 ..。";
  if (/[\\/]/.test(value)) return "名称不能包含路径分隔符。";
  return null;
}

export function editorCreationParent(rootPath: string | null, entries: readonly CreationEntry[], target?: CreationEntry): string | null {
  if (target?.isDir && !target.isSymlink) return target.path;
  const directories = entries.filter(entry => entry.isDir && !entry.isSymlink);
  return directories.length === 1 ? directories[0].path : rootPath;
}

export function editorContextMenuCanCreate(target?: Pick<CreationEntry, "isDir" | "isSymlink">): boolean {
  return !target || (target.isDir && !target.isSymlink);
}

export function editorPathBreadcrumbs(source: FileSource, path: string): EditorPathBreadcrumb[] {
  if (source.kind === "local" && isWindowsLocalPath(path)) {
    const normalized = path.replace(/\//g, "\\").replace(/\\+$/, "");
    const unc = /^(\\\\[^\\]+\\[^\\]+)(?:\\(.*))?$/.exec(normalized);
    if (unc) {
      const base = unc[1]; const items = [{ path: base, label: base }]; let current = base;
      for (const part of (unc[2] ?? "").split("\\").filter(Boolean)) { current = `${current}\\${part}`; items.push({ path: current, label: part }); }
      return items;
    }
    const drive = /^([A-Za-z]:)(?:\\(.*))?$/.exec(normalized);
    if (drive) {
      const items = [{ path: `${drive[1]}\\`, label: drive[1] }]; let current = drive[1];
      for (const part of (drive[2] ?? "").split("\\").filter(Boolean)) { current = `${current}\\${part}`; items.push({ path: current, label: part }); }
      return items;
    }
    return [{ path: normalized || path, label: normalized || path }];
  }
  const normalized = path === "/" ? "/" : path.replace(/\/+$/, "");
  if (!normalized.startsWith("/")) return [{ path: normalized, label: normalized }];
  const items = [{ path: "/", label: "/" }]; let current = "";
  for (const part of normalized.split("/").filter(Boolean)) { current = `${current}/${part}`; items.push({ path: current, label: part }); }
  return items;
}

export function canReuseEditorWorkspace(workspace: EditorWorkspace, source: FileSource, path: string, contextRoot?: string): boolean {
  return (!contextRoot || workspace.rootPath === contextRoot)
    && workspace.source.kind === source.kind
    && (source.kind === "local" || (workspace.source.kind === "sftp" && workspace.source.profileId === source.profileId))
    && (workspace.initialFile === path || (!!workspace.rootPath && editorWithinRoot(source, path, workspace.rootPath)));
}
