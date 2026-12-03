import { createRoot } from "react-dom/client";
import { useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { FileBrowser } from "../../src/sftp/FileBrowser";
import { RemoteFileTree } from "../../src/sftp/RemoteFileTree";
import { FileTransferProgress } from "../../src/sftp/FileTransferProgress";
import { useEditorSettings } from "../../src/settings/useEditorSettings";
import { useAppPalette } from "../../src/theme/useAppPalette";
import { useTheme } from "../../src/theme/useTheme";
import { SFTP_TRANSFER_PROGRESS_EVENT } from "../../src/services/sftpService";
import "../../src/theme/global.css";
const size = 3 * 1024 ** 3;
const params = new URLSearchParams(location.search);
if (params.has("theme")) localStorage.setItem("dssh.theme", params.get("theme")!);
if (params.has("color")) localStorage.setItem("dssh.app.paletteColor", params.get("color")!);
const entry = (name: string, root: string, isDir = false) => ({ name, path: `${root}/${name}`, isDir, isSymlink: false, size, modified: null });
let operation: { id: string; direction: "upload" | "download" | "copy"; path: string; destination: string; reject: (error: unknown) => void; resolve: () => void } | undefined;
const destinations: string[] = [];
const completedDownloads: string[] = [];
let cancelled = 0;
let remoteReads = 0;
let localReads = 0;
let remoteHomes = 0;
let localHomes = 0;
let releaseHome: (() => void) | undefined;
let rejectCancel: (() => void) | undefined;
let nativeMeasures = 0;
let releaseMeasure: (() => void) | undefined;
window.addEventListener("fixture:release-measure", () => releaseMeasure?.());
window.addEventListener("fixture:native-drop", (event) => {
  const detail = (event as CustomEvent).detail;
  void emit("tauri://drag-drop", { paths: detail.paths ?? ["/local/local-01.bin"], position: detail.position });
});
window.addEventListener("fixture:release-home", () => releaseHome?.());
window.addEventListener("fixture:reject-cancel", () => rejectCancel?.());
const readFailure = () => {
  if (params.has("unknownReadError")) throw new Error("synthetic internal fixture-secret");
  throw { code: "sftp_error", message: "synthetic internal fixture-secret https://user:password@internal.invalid" };
};
mockWindows("main");
mockIPC((command, args) => {
  if (command === "plugin:window|inner_size") {
    nativeMeasures++;
    document.documentElement.dataset.nativeMeasures = String(nativeMeasures);
    if (nativeMeasures > 1 && params.has("dropMeasureError")) throw new Error("synthetic internal fixture-secret");
    if (nativeMeasures === 2 && params.has("slowDropMeasure")) {
      document.documentElement.dataset.measurePending = "true";
      return new Promise((resolve, reject) => { releaseMeasure = () => {
        if (params.has("slowDropError")) reject(new Error("synthetic internal fixture-secret"));
        else resolve({ width: window.innerWidth, height: window.innerHeight });
      }; });
    }
    return { width: window.innerWidth, height: window.innerHeight };
  }
  if (params.has("fileActionError") && /^sftp_(local_)?(create_file|create_dir|rename|delete|delete_recursive)$/.test(command)) {
    document.documentElement.dataset.actionCalls = String(Number(document.documentElement.dataset.actionCalls ?? "0") + 1);
    if (params.has("unknownActionError")) throw new Error("synthetic internal fixture-secret");
    throw { code: "io_error", message: "synthetic internal fixture-secret" };
  }
  if (command === "plugin:window|scale_factor") return 1;
  if (command === "sftp_home") {
    if (++remoteHomes === 1 && params.has("remoteHomeError")) return readFailure();
    if (remoteHomes >= 2 && params.has("pathHomeError")) return readFailure();
    if (remoteHomes === 2 && params.has("slowHome")) {
      document.documentElement.dataset.homePending = "true";
      return new Promise((resolve, reject) => { releaseHome = () => {
        if (params.has("slowHomeError")) reject({ code: "sftp_error", message: "synthetic internal fixture-secret" }); else resolve("/remote");
      }; });
    }
    return "/remote";
  }
  if (command === "sftp_local_home") { if (++localHomes === 1 && params.has("localHomeError")) return readFailure(); return "/local"; }
  if (command === "sftp_local_roots") return [{ path: "/", label: "/" }];
  if (command === "sftp_list" || command === "sftp_local_list") {
    const read = command === "sftp_list" ? ++remoteReads : ++localReads;
    if ((params.has("remoteReadError") && command === "sftp_list") || (params.has("localReadError") && command === "sftp_local_list")) {
      if (read === 1) return readFailure();
    }
    const path = String(args?.path ?? (command === "sftp_list" ? "/remote" : "/local"));
    if (params.has("copyCleanupError") && path.endsWith("/folder")) return { path, entries: [] };
    const prefix = params.has("queue") && command === "sftp_local_list" ? "local-" : "file-";
    const downloaded = prefix === "local-" ? completedDownloads.flatMap((destination) => {
      const split = destination.lastIndexOf("/");
      return destination.slice(0, split) === path ? [entry(destination.slice(split + 1), path)] : [];
    }) : [];
    return { path, entries: [entry("folder", path, true), ...downloaded, ...Array.from({ length: 80 }, (_, i) => entry(`${prefix}${String(i).padStart(2, "0")}.bin`, path))] };
  }
  if (command === "plugin:dialog|save") return "/synthetic-download.bin";
  if (command === "plugin:dialog|open") { if (params.has("pickerError")) throw new Error("synthetic internal fixture-secret"); return "/chosen"; }
  if (command === "plugin:opener|reveal_item_in_dir") {
    if (params.has("revealError")) throw new Error("synthetic internal fixture-secret");
    document.body.dataset.revealed = JSON.stringify(args?.paths);
    return;
  }
  if (command === "sftp_download" || command === "sftp_upload") {
    if (command === "sftp_upload") document.documentElement.dataset.uploadCalls = String(Number(document.documentElement.dataset.uploadCalls ?? "0") + 1);
    if (params.has("transferFailure")) {
      if (/(?:file|local)-00\.bin$/.test(String(args?.remotePath))) throw { code: command === "sftp_download" ? "sftp_download_error" : "sftp_upload_error", message: "synthetic internal fixture-secret" };
      completedDownloads.push(String(args?.localPath)); return;
    }
    return new Promise<void>((resolve, reject) => {
    const destination = String(args?.localPath);
    operation = { id: String(args?.operationId), path: String(args?.remotePath), destination, direction: command === "sftp_download" ? "download" : "upload", reject, resolve };
    destinations.push(destination);
    setTimeout(() => void sendProgress(), 50);
  }); }
  if (command === "sftp_copy_remote" && params.has("copyCleanupError")) return new Promise<void>((resolve, reject) => {
    operation = { id: String(args?.operationId), path: String(args?.source), destination: String(args?.destination), direction: "copy", resolve, reject };
  });
  if (command === "sftp_cancel_operation") {
    if (params.has("lateCancelError")) {
      document.documentElement.dataset.cancelPending = "true";
      return new Promise((_, reject) => { rejectCancel = () => reject(new Error("synthetic internal fixture-secret")); });
    }
    if (params.has("cancelError")) throw new Error("synthetic internal fixture-secret");
    if (params.has("copyCleanupError")) { operation?.reject({ code: "sftp_copy_cleanup", message: "传输已取消。" }); operation = undefined; return; }
    cancelled++; operation?.reject({ code: "sftp_cancelled", message: "传输已取消。" }); operation = undefined; return;
  }
  if (command === "sftp_read_text" || command === "sftp_local_read_text") return { path: args?.path, content: "synthetic editor content", language: "plaintext" };
  if (command === "editor_set_native_context") return;
  throw new Error(`Unexpected fixture command: ${command}`);
}, { shouldMockEvents: true });
async function sendProgress(unknown = false, otherOperation = false) {
  if (!operation) return;
  await emit(SFTP_TRANSFER_PROGRESS_EVENT, { operationId: otherOperation ? "unrelated-operation" : operation.id, profileId: "synthetic-profile", direction: operation.direction, path: operation.path, name: otherOperation ? "wrong.bin" : operation.path.split("/").at(-1), transferred: size / 2, total: unknown ? null : size, done: false });
}
function Fixture() {
  useTheme();
  const settings = useEditorSettings("monospace", 14);
  const { setPaletteColor } = useAppPalette();
  const [status, setStatus] = useState("");
  const [active, setActive] = useState(true);
  const [profileId, setProfileId] = useState("synthetic-profile");
  const tree = params.has("tree");
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <header style={{ display: "flex", gap: 8, flexWrap: "wrap", flex: "none", padding: 8 }}>
      {params.has("nativeDrop") ? <><button onClick={() => setActive(value => !value)}>切换活动页</button><button onClick={() => setProfileId("another-profile")}>切换同路径连接</button></> : null}
      <button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "light" ? "dark" : "light"; }}>切换深浅</button>
      <button onClick={() => setPaletteColor("#6b72c4")}>自定义配色</button>
      <button onClick={() => void sendProgress(true)}>未知总量</button>
      <button onClick={() => void sendProgress(false, true)}>其他操作事件</button>
      <button onClick={() => { document.querySelector(".remote-file-tree__body, .sftp-dual-browser__list")?.scrollTo(0, 99999); setStatus(`取消次数 ${cancelled}`); }}>滚动到底</button>
      {params.has("queue") ? <button onClick={() => {
        const current = operation;
        operation = undefined;
        if (current) {
          completedDownloads.push(current.destination);
          current.resolve();
        }
        setStatus(destinations.join(", "));
      }}>完成当前传输</button> : null}
      <output>{status}</output>
    </header>
    <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
      {params.has("component") ? <div style={{ width: "100%", alignSelf: "end" }}><FileTransferProgress direction="upload" name="超长文件名-large-image-backup-3GiB.bin" transferred={size / 2} total={params.has("unknown") ? null : size} onCancel={() => setStatus("组件已取消")} /></div>
        : tree ? <RemoteFileTree profileId="synthetic-profile" initialRootPath="/remote" activeFilePath={null} onClose={() => {}} onFileRemoved={() => {}} onFileRenamed={() => {}} onOpenFile={() => {}} />
        : <FileBrowser profileId={profileId} active={active} tabId="transfer-qa" editorOptions={settings.options} singleRemote={params.has("queue")} />}
    </div>
  </main>;
}
const root = createRoot(document.getElementById("root")!);
import.meta.hot?.dispose(() => root.unmount());
root.render(<Fixture />);
