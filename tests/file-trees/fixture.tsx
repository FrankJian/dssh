import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { LocalFileTree } from "../../src/sftp/LocalFileTree";
import { RemoteFileTree } from "../../src/sftp/RemoteFileTree";
import { useAppPalette } from "../../src/theme/useAppPalette";
import { useTheme } from "../../src/theme/useTheme";
import "../../src/theme/global.css";

const query = new URLSearchParams(location.search);
localStorage.setItem("dssh.theme", query.get("theme") ?? "light");
localStorage.setItem("dssh.app.paletteColor", query.get("color") ?? "#6b72c4");
const reads: { source: string; path: string }[] = [];
const counts = new Map<string, number>();
let propertyReads = 0;
const actions: { command: string; args: unknown }[] = [];
const transfers: { command: string; args: Record<string, unknown> }[] = [];
let pickerCount = 0;
let cancelCount = 0;
const running = new Map<string, (reason: unknown) => void>();
let rejectCancel: (() => void) | undefined;
let measureCount = 0;
window.addEventListener("fixture:reject-tree-cancel", () => rejectCancel?.());
window.addEventListener("fixture:tree-progress", event => {
  const last = transfers.at(-1);
  if (last) void emit("sftp://transfer-progress", { ...last.args, profileId: last.args.profileId,
    name: "current.bin", path: last.args.remotePath, direction: last.command === "sftp_upload" ? "upload" : "download", transferred: 1024, total: 4096, done: false, ...(event as CustomEvent).detail });
});
window.addEventListener("fixture:tree-native", event => {
  void emit("tauri://drag-drop", { paths: ["/local/native.bin"], position: (event as CustomEvent).detail });
});
const pending: { source: string; path: string; operationId?: string; resolve: () => void; reject: () => void; cancel?: () => void }[] = [];
const entry = (path: string, isDir = false) => ({ name: path.split("/").at(-1)!, path, isDir, isSymlink: false, size: 10, modified: null });
function syncPending() { document.documentElement.dataset.pendingReads = JSON.stringify(pending.map(({ source, path }) => ({ source, path }))); }
window.addEventListener("fixture:release-tree", event => {
  const { index = 0, failed = false } = (event as CustomEvent).detail ?? {};
  const request = pending.splice(index, 1)[0];
  if (request) (failed ? request.reject : request.resolve)();
  syncPending();
});
const failure = () => { throw { code: "sftp_error", message: "synthetic internal fixture-secret https://user:password@internal.invalid" }; };
function defer(source: string, path: string, result: unknown) {
  return new Promise((resolve, reject) => {
    pending.push({ source, path, resolve: () => resolve(result), reject: () => reject(new Error("synthetic internal fixture-secret")) });
    syncPending();
  });
}
mockWindows("main");
mockIPC((command, args) => {
  if (command === "plugin:window|inner_size") {
    if (++measureCount > 1 && query.has("nativeMeasureError")) throw new Error("synthetic internal fixture-secret");
    return { width: innerWidth, height: innerHeight };
  }
  if (command === "plugin:window|scale_factor") return 1;
  if (command === "sftp_local_roots") return [{ path: "/", label: "/" }];
  const source = command.startsWith("sftp_local_") ? "local" : String(args?.profileId);
  if (command === "plugin:dialog|save" || command === "plugin:dialog|open") {
    document.documentElement.dataset.treePickers = String(++pickerCount);
    if (query.has("pickerError") || (query.has("secondPickerError") && pickerCount === 2)) throw new Error("synthetic internal fixture-secret");
    if (query.has("cancelPicker")) return null;
    const selected = command.endsWith("save") ? `/downloads/${(args?.options as { defaultPath: string }).defaultPath}` : ["/local/a.bin", "/local/b.bin"];
    return query.has("holdPicker") ? defer(source, "picker", selected) : selected;
  }
  if (["sftp_upload", "sftp_download", "sftp_download_dir"].includes(command)) {
    const record = { command, args: { ...args } };
    transfers.push(record);
    document.documentElement.dataset.treeTransfers = JSON.stringify(transfers);
    if (query.has("transferError") && transfers.length === 1) return failure();
    if (query.has("instantTransfer") || (query.has("transferError") && transfers.length > 1)) return;
    return new Promise((resolve, reject) => {
      const id = String(args?.operationId);
      running.set(id, reject);
      pending.push({ source, path: String(args?.remotePath), operationId: id, resolve: () => { running.delete(id); resolve(undefined); }, reject: () => { running.delete(id); reject(new Error("synthetic internal fixture-secret")); } });
      syncPending();
    });
  }
  if (command === "sftp_cancel_operation") {
    document.documentElement.dataset.treeCancels = String(++cancelCount);
    if (query.has("lateCancelError")) return new Promise((_, reject) => { rejectCancel = () => reject(new Error("synthetic internal fixture-secret")); });
    if (query.has("cancelError")) throw new Error("synthetic internal fixture-secret");
    if (!query.has("cancelRace")) {
      const id = String(args?.operationId);
      const index = pending.findIndex(item => item.operationId === id);
      if (query.has("cancelResult") && index >= 0 && pending[index].cancel) pending[index].cancel!();
      else running.get(id)?.({ code: "sftp_cancelled", message: "传输已取消。" });
      running.delete(id);
      if (index >= 0) pending.splice(index, 1);
      syncPending();
    }
    return;
  }
  if (command === "sftp_file_info") {
    const info = { ...entry(String(args?.remotePath)), permissions: query.has("noPermissions") ? null : 0o644, user: "synthetic-user", group: "synthetic-group" };
    if (query.has("infoError") && ++propertyReads === 1) return failure();
    if (query.has("holdInfo")) return defer(source, "properties", info);
    return info;
  }
  if (/^sftp_(local_)?(create_file|create_dir|rename|delete|delete_recursive|set_permissions|move_entries)$/.test(command)) {
    actions.push({ command, args });
    document.documentElement.dataset.fileActions = JSON.stringify(actions);
    if (query.has("actionError") || (query.has("permissionError") && command === "sftp_set_permissions")) return failure();
    if (query.has("holdPermissions") && command === "sftp_set_permissions") return defer(source, "permissions", undefined);
    if (query.has("holdMove") && command === "sftp_local_rename") return defer(source, "move", undefined);
    if (command === "sftp_delete_recursive") {
      const result = { deleted: query.has("directoryDeleteCount") ? 7 : 1, total: 1, cancelled: false };
      if (!query.has("holdDelete")) return result;
      return new Promise((resolve, reject) => {
        const id = String(args?.operationId); running.set(id, reject);
        pending.push({ source, path: "delete", operationId: id, resolve: () => { running.delete(id); resolve(result); }, reject: () => { running.delete(id); reject(new Error("synthetic internal fixture-secret")); }, cancel: () => resolve({ deleted: 0, total: 0, cancelled: true }) });
        syncPending();
      });
    }
    const result = command === "sftp_move_entries" ? (args?.sources as string[]).map(path => `${args?.targetDir}/${path.split("/").at(-1)}`)
      : command === "sftp_create_file" ? `${args?.parentPath}/${args?.name}`
      : command === "sftp_rename" ? `${String(args?.remotePath).slice(0, String(args?.remotePath).lastIndexOf("/"))}/${args?.newName}` : undefined;
    if (query.has("holdMutation") && ["sftp_create_file", "sftp_create_dir", "sftp_rename", "sftp_move_entries"].includes(command)) return defer(source, command, result);
    return result;
    return;
  }
  if (command === "sftp_delete_preview") {
    const previews = JSON.parse(document.documentElement.dataset.deletePreviews ?? "[]");
    previews.push({ profileId: args?.profileId, path: args?.remotePath });
    document.documentElement.dataset.deletePreviews = JSON.stringify(previews);
    if (query.has("previewError")) return failure();
    const preview = { path: args?.remotePath, files: 1, directories: 0, symlinks: 0, paths: [args?.remotePath], truncated: false };
    return query.has("holdPreview") ? defer(source, "preview", preview) : preview;
  }
  if (command === "sftp_home" || command === "sftp_local_home") {
    if (query.has("holdHome")) return defer(source, "home", "/root");
    return "/root";
  }
  if (command === "sftp_list" || command === "sftp_local_list") {
    const path = String(args?.path);
    const key = `${source}:${path}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    reads.push({ source, path });
    document.documentElement.dataset.treeReads = JSON.stringify(reads);
    if (query.has("rootError") && path === "/root" && count === 1) return failure();
    if (query.has("rootRefreshError") && path === "/root" && count === 2) return failure();
    if (query.has("childError") && path.endsWith("/branch") && count === 1) return failure();
    const result = { path, entries: path.endsWith("/branch") ? [entry(`${path}/${source}-child-${count}.txt`)]
      : [entry(`${path}/branch`, true), entry(`${path}/${source}-${path.slice(1)}.txt`), ...(query.has("extraFiles") ? [entry(`${path}/extra.txt`)] : [])] };
    if ((query.has("holdRoot") && path === "/slow") || (query.has("holdChild") && path.endsWith("/branch"))) return defer(source, path, result);
    return result;
  }
  throw new Error(`Unexpected fixture command: ${command}`);
}, { shouldMockEvents: true });
function Fixture() {
  useTheme(); useAppPalette();
  const [profile, setProfile] = useState("profile-a");
  const [initialRootPath, setInitialRootPath] = useState<string | undefined>(query.has("holdHome") ? undefined : "/root");
  const [mounted, setMounted] = useState(true);
  const [opened, setOpened] = useState("");
  const [removed, setRemoved] = useState("");
  const rename = (oldPath: string, newPath: string) => {
    document.documentElement.dataset.renameCallbacks = JSON.stringify([...(JSON.parse(document.documentElement.dataset.renameCallbacks ?? "[]")), { oldPath, newPath }]);
  };
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column", minWidth: 0 }}>
    <header style={{ flex: "none", padding: 8 }}>
      <button onClick={() => setProfile("profile-b")}>切换连接</button>
      <button onClick={() => setMounted(value => !value)}>切换挂载</button>
      {query.has("externalRoot") ? <button onClick={() => setInitialRootPath("/next")}>切换根目录</button> : null}
      <output>{opened}</output>
      <output data-removed>{removed}</output>
    </header>
    <div style={{ display: "flex", flex: 1, minHeight: 0, width: query.has("narrow") ? 240 : 380, maxWidth: "100%" }}>
      {mounted ? query.has("local") ? <LocalFileTree initialRootPath={initialRootPath} activeFilePath={null} onClose={() => setMounted(false)} onOpenFile={entry => setOpened(entry.path)} />
        : <RemoteFileTree profileId={profile} initialRootPath={initialRootPath} activeFilePath={null} onClose={() => setMounted(false)} onFileRemoved={setRemoved} onFileRenamed={rename} onOpenFile={entry => setOpened(entry.path)} /> : null}
    </div>
  </main>;
}
const fixture = <Fixture />;
createRoot(document.getElementById("root")!).render(query.has("strict") ? <StrictMode>{fixture}</StrictMode> : fixture);
