import { createRoot } from "react-dom/client";
import { useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { FileBrowser } from "../../src/sftp/FileBrowser";
import { RemoteFileTree } from "../../src/sftp/RemoteFileTree";
import { FileTransferProgress } from "../../src/sftp/FileTransferProgress";
import { useEditorSettings } from "../../src/settings/useEditorSettings";
import { useAppPalette } from "../../src/theme/useAppPalette";
import { SFTP_TRANSFER_PROGRESS_EVENT } from "../../src/services/sftpService";
import "../../src/theme/global.css";
const size = 3 * 1024 ** 3;
const params = new URLSearchParams(location.search);
const entry = (name: string, root: string, isDir = false) => ({ name, path: `${root}/${name}`, isDir, isSymlink: false, size, modified: null });
let operation: { id: string; direction: "upload" | "download"; reject: (error: unknown) => void } | undefined;
let cancelled = 0;
mockWindows("main");
mockIPC((command, args) => {
  if (command === "plugin:window|scale_factor") return 1;
  if (command === "sftp_home") return "/remote";
  if (command === "sftp_local_home") return "/local";
  if (command === "sftp_local_roots") return [{ path: "/", label: "/" }];
  if (command === "sftp_list" || command === "sftp_local_list") {
    const path = String(args?.path ?? (command === "sftp_list" ? "/remote" : "/local"));
    return { path, entries: [entry("folder", path, true), ...Array.from({ length: 80 }, (_, i) => entry(`file-${String(i).padStart(2, "0")}.bin`, path))] };
  }
  if (command === "plugin:dialog|save") return "/synthetic-download.bin";
  if (command === "sftp_download" || command === "sftp_upload") return new Promise<void>((_resolve, reject) => {
    operation = { id: String(args?.operationId), direction: command === "sftp_download" ? "download" : "upload", reject };
    setTimeout(() => void sendProgress(), 50);
  });
  if (command === "sftp_cancel_operation") { cancelled++; operation?.reject({ code: "sftp_cancelled", message: "传输已取消。" }); operation = undefined; return; }
  if (command === "sftp_read_text" || command === "sftp_local_read_text") return { path: args?.path, content: "synthetic editor content", language: "plaintext" };
  if (command === "editor_set_native_context") return;
  throw new Error(`Unexpected fixture command: ${command}`);
}, { shouldMockEvents: true });
async function sendProgress(unknown = false, otherOperation = false) {
  if (!operation) return;
  await emit(SFTP_TRANSFER_PROGRESS_EVENT, { operationId: otherOperation ? "unrelated-operation" : operation.id, profileId: "synthetic-profile", direction: operation.direction, path: "/remote/file-00.bin", name: otherOperation ? "wrong.bin" : "file-00.bin", transferred: size / 2, total: unknown ? null : size, done: false });
}
function Fixture() {
  const settings = useEditorSettings("monospace", 14);
  const { setPaletteColor } = useAppPalette();
  const [status, setStatus] = useState("");
  const tree = params.has("tree");
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <header style={{ display: "flex", gap: 8, flexWrap: "wrap", flex: "none", padding: 8 }}>
      <button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "light" ? "dark" : "light"; }}>切换深浅</button>
      <button onClick={() => setPaletteColor("#6b72c4")}>自定义配色</button>
      <button onClick={() => void sendProgress(true)}>未知总量</button>
      <button onClick={() => void sendProgress(false, true)}>其他操作事件</button>
      <button onClick={() => { document.querySelector(".remote-file-tree__body, .sftp-dual-browser__list")?.scrollTo(0, 99999); setStatus(`取消次数 ${cancelled}`); }}>滚动到底</button>
      <output>{status}</output>
    </header>
    <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
      {params.has("component") ? <div style={{ width: "100%", alignSelf: "end" }}><FileTransferProgress direction="upload" name="超长文件名-large-image-backup-3GiB.bin" transferred={size / 2} total={params.has("unknown") ? null : size} onCancel={() => setStatus("组件已取消")} /></div>
        : tree ? <RemoteFileTree profileId="synthetic-profile" initialRootPath="/remote" activeFilePath={null} onClose={() => {}} onFileRemoved={() => {}} onFileRenamed={() => {}} onOpenFile={() => {}} />
        : <FileBrowser profileId="synthetic-profile" tabId="transfer-qa" editorOptions={settings.options} />}
    </div>
  </main>;
}
const root = createRoot(document.getElementById("root")!);
import.meta.hot?.dispose(() => root.unmount());
root.render(<Fixture />);
