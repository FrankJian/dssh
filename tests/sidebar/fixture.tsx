/** Production App with synthetic IPC. Isolated localhost origin; no host/file access. */
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emptyRdpProfile } from "../../src/models/rdp";
import { connectionFormFixture } from "./connectionFormFixture";
import "../../src/theme/global.css";
const query = new URLSearchParams(location.search);
if (query.has("glassQA")) Object.assign(globalThis, { isTauri: true });
const formFixture = connectionFormFixture(query);
if (query.has("sidebarWidth")) localStorage.setItem("dssh.ssh.panelWidth", query.get("sidebarWidth")!);
localStorage.setItem("dssh.navigation.icons.v3", JSON.stringify(["sessions", "connections", "tools", "sftp", "s3", "artifactory", "editor", "browser", "assistant"]));
if (query.has("theme")) localStorage.setItem("dssh.theme", query.get("theme")!);
if (query.has("color")) localStorage.setItem("dssh.app.paletteColor", query.get("color")!);
if (query.has("reset")) { localStorage.removeItem("dssh.sidebar.collapsed"); localStorage.removeItem("dssh.editor.workspaces.v1"); }
const connectionList = query.has("connectionList");
const sessionSidebar = query.has("sessionSidebar");
if (sessionSidebar) localStorage.setItem("dssh.recentConnections", JSON.stringify(["ssh-dev"]));
const shortcutFixture = { writes: [] as unknown[] };
if (query.has("shortcutQA")) Object.assign(window, { shortcutFixture });
const sidebarSessions = [
  { id: "ssh-ready", profileId: "ssh-dev", kind: "ssh", title: "开发服务器", status: "connected" },
  { id: "ssh-failed", profileId: "ssh-dev", kind: "ssh", title: "开发服务器", status: "failed",
    failure: { code: "ssh_authentication", summary: "SSH 认证失败，请检查用户名和凭据。" } },
];
if (connectionList) localStorage.setItem("dssh.sessionManager.view", "list");
let browser: { id: string; owner: string; title: string; url: string; loading: boolean } | null = null;
let updateChecks = 0;
const closedUpdateResources: number[] = [];
let artifactoryRootRequests = 0;
let releaseArtifactoryRefresh: (() => void) | undefined;
window.addEventListener("fixture:release-artifactory-refresh", () => releaseArtifactoryRefresh?.());
const issue = (message: string) => {
  let report = document.getElementById("fixture-error");
  if (!report) { report = document.createElement("pre"); report.id = "fixture-error"; Object.assign(report.style, { position: "fixed", bottom: "0", right: "0", zIndex: "99999", color: "#fff", background: "#8b2323", maxWidth: "80vw" }); document.body.append(report); }
  report.textContent += `${message}\n`;
};
window.addEventListener("error", e => issue(e.message));
window.addEventListener("unhandledrejection", e => issue(String(e.reason)));
mockWindows("main");
const materialFixture = { reduced: false, unsupported: false, fail: false, expanded: false, calls: [] as unknown[] };
Object.assign(window, { materialFixture });
let locked = query.has("lockQA");
let attempts = 0;
mockIPC((command, args) => {
  if (query.has("lockQA") && (command === "get_app_lock_status" || command === "unlock_app")) {
    if (command === "unlock_app") {
      if (++attempts === 1) throw { code: "app_lock_password", message: "无法解锁，请重试。" };
      locked = false;
    }
    return { locked, settings: { enabled: true, hasPassword: true, autoLockEnabled: false, timeoutMinutes: 15 } };
  }
  if (["database_list_profiles", "database_list_sessions", "database_list_capabilities"].includes(command)) return [];
  if (["database_list_saved_queries", "database_list_history"].includes(command)) return { items: [], nextCursor: null };
  if (query.has("dockQA") && command === "ai_save_conversation") return;
  if (query.has("dockQA") && command === "ai_load_providers") return [{
    id: "fixture-service", label: "示例服务", baseUrl: "https://example.invalid/v1", hasApiKey: false,
    extraHeaders: [], model: "fixture-model", proxyUrl: "", kind: "openai-responses",
    models: [{ id: "fixture-model", displayName: "示例模型", contextWindow: 8192, maxOutputTokens: 1024,
      inputTypes: ["text"], reasoningEffort: null, reasoningLevels: [] }],
  }];
  if (command === "ai_local_agents" || command === "ai_mcp_list" || command === "ai_background_sessions") return [];
  if (command === "plugin:window|is_focused") return true;
  if (command === "plugin:window|is_minimized") return false;
  if (sessionSidebar && command === "agent_attention_attach") {
    return { sessionId: args?.sessionId, generation: 1, requestId: "", pending: false, clicked: false };
  }
  if (query.has("shortcutQA")) {
    if (command === "write_ssh_session") { shortcutFixture.writes.push(args?.request); return; }
    if (command === "sftp_home" || command === "sftp_local_home") return "/fixture";
    if (command === "sftp_local_roots") return [{ path: "/", label: "/" }];
    if (command === "sftp_list" || command === "sftp_local_list") return { path: args?.path ?? "/fixture", entries: [] };
  }
  if (command === "apply_window_material" || command === "window_material_support") {
    const material = args?.material as { enabled: boolean } | undefined;
    materialFixture.calls.push(material);
    if (materialFixture.fail && material?.enabled) throw new Error("synthetic native error");
    return { windowMode: !materialFixture.reduced && !materialFixture.unsupported, kind: materialFixture.unsupported ? "none" : "liquidGlass", reducedTransparency: materialFixture.reduced,
      reason: materialFixture.reduced ? "系统已启用减少透明度或高对比度。" : materialFixture.unsupported ? "当前系统不支持原生玻璃材质。" : null };
  }
  if (command === "plugin:window|is_fullscreen") return materialFixture.expanded;
  const formResult = formFixture?.(command, args);
  if (formResult) return formResult.value;
  if (query.has("artifactoryQA")) {
    if (command === "list_artifactory_profiles") return [
      { id: "art-a", name: "构件库 A", baseUrl: "https://a.example.test", hasToken: true },
      { id: "art-b", name: "构件库 B", baseUrl: "https://b.example.test", hasToken: true },
    ];
    if (command === "artifactory_repositories") return [{ key: args?.profileId === "art-a" ? "repo-a" : "repo-b", type: "LOCAL", packageType: "Generic" }];
    if (command === "artifactory_list_folder") {
      if (args?.profileId === "art-a" && ++artifactoryRootRequests === 2 && query.has("staleRefresh")) {
        document.documentElement.dataset.artifactoryRefreshPending = "true";
        return new Promise(resolve => {
          releaseArtifactoryRefresh = () => {
            resolve({ children: [{ uri: "/stale-a.txt", folder: false }] });
            document.documentElement.dataset.artifactoryRefreshReleased = "true";
          };
        });
      }
      return { children: [{ uri: args?.profileId === "art-a" ? "/a.txt" : "/b.txt", folder: false }] };
    }
    if (command === "artifactory_item_info") return { size: "1024", properties: {}, checksums: {} };
    if (command === "save_artifactory_profile") {
      if (query.has("artifactorySaveSuccess")) {
        const request = args?.request as { id?: string; name: string; baseUrl: string; token?: string };
        document.documentElement.dataset.artifactoryKeptToken = String(request.token === undefined);
        return { id: request.id ?? "art-new", name: request.name, baseUrl: request.baseUrl, hasToken: true };
      }
      throw { code: "storage_error", message: "synthetic internal fixture-secret" };
    }
    if (command === "plugin:dialog|open" || command === "plugin:dialog|save") throw new Error("synthetic picker fixture-secret");
  }
  if (command === "plugin:updater|check" && query.has("updateFailure")) {
    if (++updateChecks === 1) throw new Error("synthetic updater proxy http://fixture-user:fixture-secret@proxy.invalid");
    return null;
  }
  if (command === "app_update_endpoint_diagnostics" && query.has("updateFailure")) {
    return [{ url: "https://github.com/FrankJian/dssh/releases/latest/download/latest.json", error: "更新服务器返回了非成功状态。", failure: "http", httpStatus: 503 }];
  }
  if (command === "plugin:updater|check" && query.has("updateResource")) {
    return { rid: ++updateChecks, currentVersion: "0.7.0-fixture", version: "99.0.0-fixture", body: "合成更新", rawJson: {} };
  }
  if (command === "plugin:updater|download_and_install" && query.has("updateResource")) {
    throw new Error("synthetic install failure /private/fixture-secret");
  }
  if (command === "plugin:resources|close" && query.has("updateResource")) {
    closedUpdateResources.push(args?.rid as number);
    document.documentElement.dataset.closedUpdateResources = JSON.stringify(closedUpdateResources);
    return;
  }
  if (command === "export_profiles_yaml") return "profiles: []\n";
  if (command === "plugin:app|version") return "0.7.0-fixture";
  if (command === "plugin:app|tauri_version") return "2.0.0-fixture";
  if (query.has("backgroundPickerError") && command === "plugin:dialog|open") {
    throw new Error("synthetic native picker failure /internal/path fixture-secret");
  }
  if (query.has("backgroundQA") && command === "plugin:dialog|open") return "C:\\wallpapers\\sample.png";
  if (query.has("backgroundQA") && command === "read_image_data_url") {
    if (String(args?.path).includes("missing")) throw new Error("synthetic missing image");
    return `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><defs><linearGradient id="g"><stop stop-color="#96b7ab"/><stop offset="1" stop-color="#344a67"/></linearGradient></defs><path fill="url(#g)" d="M0 0h800v400H0z"/></svg>')}`;
  }
  if (sessionSidebar && command === "list_ssh_sessions") return query.has("shortcutSingle") ? sidebarSessions.slice(0, 1) : sidebarSessions;
  if (sessionSidebar && command === "subscribe_terminal_output") {
    return { session: sidebarSessions.find((session) => session.id === args?.sessionId), data: "", startOffset: 0, endOffset: 0 };
  }
  if (sessionSidebar && ["unsubscribe_terminal_output", "resize_ssh_session"].includes(command)) return;
  if (query.has("connectionFormError") && command === "save_rdp_profile") {
    throw { code: "storage_error", message: "synthetic internal path", details: { secret: "synthetic sensitive value" } };
  }
  if (connectionList && command === "list_ssh_profiles") {
    const defaults = { host: "server.example.test", port: 22, username: "dev", authMethod: "password", favorite: false, createdAt: "", updatedAt: "" };
    return [
      { ...defaults, id: "ssh-dev", name: "开发服务器", icon: "server", folder: "工程/开发", tags: ["开发"] },
      { ...defaults, id: "sftp-build", name: "构建产物", connectionType: "sftp", icon: "folder", tags: ["构建", "共享"] },
    ];
  }
  if (connectionList && command === "list_rdp_profiles") {
    return [{ ...emptyRdpProfile(), id: "rdp-test", name: "Windows 测试机", host: "desktop.example.test", username: "qa", skipCertificateVerification: true }];
  }
  if (command === "list_system_font_families") {
    const fixture = window as Window & { fontRequests?: number };
    fixture.fontRequests = (fixture.fontRequests ?? 0) + 1;
    return ["Fixture Mono"];
  }
  if (command === "list_jumpserver_profiles") return [{ id: "fixture-jms", name: "JumpServer 验收", coreUrl: "https://fixture.invalid", keyId: "", orgId: "fixture", hasCredential: false, authKind: "password", username: "fixture", sshProfileId: null }];
  if (command === "jumpserver_identity") return { userId: "fixture", username: "fixture", orgId: "fixture", generation: "fixture-generation" };
  if (command === "jumpserver_list_nodes") return { results: [{ id: "fixture-node", name: "验收目录", key: "1" }], count: 1, hasMore: false };
  if (command === "jumpserver_list_assets") return { results: [], count: 0, hasMore: false };
  if (command === "plugin:window|scale_factor") return 1;
  if (command === "plugin:window|inner_size") return { width: 1280, height: 800 };
  if (command === "plugin:window|is_maximized") return false;
  if (command === "get_app_lock_status") return { locked: false, settings: { enabled: false, hasPassword: false, autoLockEnabled: false, timeoutMinutes: 15 } };
  if (["list_ssh_profiles", "list_ssh_credentials", "list_terminal_sessions", "list_ssh_sessions", "list_sessions", "list_detached_workspaces", "list_rdp_profiles", "list_rdp_sessions", "list_smb_profiles", "list_jumpserver_profiles", "list_s3_profiles", "list_artifactory_profiles", "artifactory_list_transfers", "ai_load_providers", "ai_list_conversations"].includes(command)) return [];
  if (["plugin:event|unlisten", "editor_set_native_context", "editor_unwatch_files", "record_app_activity", "set_window_effects", "resize_browser", "mount_browser", "close_editor_workspace", "editor_close_workspace"].includes(command)) return;
  if (command === "ai_create_conversation") return { id: "fixture-conversation", title: "新对话", items: [], draft: "", selection: null, localAgent: null };
  if (command === "rdp_engine_status") return { available: false, reason: "Synthetic UI fixture" };
  if (command === "list_browser_tabs") return { revision: 1, tabs: browser ? [browser] : [], activeId: browser?.id ?? null };
  if (command === "open_browser") {
    browser = { id: "fixture-browser", owner: "main", title: "浏览器", url: "about:blank", loading: false };
    void emit("browser://tabs-changed", { revision: 2, tabs: [browser], activeId: browser.id });
    return browser;
  }
  if (command === "editor_open_workspace") {
    const request = args?.request as { source: object; path?: string; directory?: boolean };
    return { id: `fixture-editor-${Date.now()}`, source: request.source, rootPath: request.directory ? request.path ?? null : null, initialFile: request.directory ? null : request.path ?? null };
  }
  if (command === "plugin:dialog|open") return "/fixture";
  if (command === "editor_list") return { path: args?.path, entries: [{ name: "example.txt", path: "/fixture/example.txt", isDir: false, isSymlink: false, size: 14, modified: null }] };
  if (command === "editor_watch_files") return "fixture-watch";
  if (command === "editor_read_text") return { source: { kind: "local" }, path: (args?.request as { path: string }).path, content: "Hello sidebar\n", encoding: "utf-8", lineEnding: "lf", bom: false, readOnly: false, versionToken: "fixture-v1" };
  if (command === "editor_inspect_file") return { source: { kind: "local" }, path: args?.path, versionToken: "fixture-v1", readOnly: false, byteLength: 14 };
  issue(command); throw new Error(`Unexpected fixture IPC: ${command}`);
}, { shouldMockEvents: true });
const { default: App } = await import("../../src/app/App");
createRoot(document.getElementById("root")!).render(<App />);

// Read-only frame evidence after a real user click; never drives application state.
if (query.has("motion")) {
  let revision = 0;
  document.addEventListener("click", event => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-sidebar-details-toggle]")) return;
    const run = ++revision;
    const root = [...document.querySelectorAll<HTMLElement>(".sidebar-motion, .app-shell")]
      .find(node => node.getClientRects().length && (node.classList.contains("sidebar-motion") || !!node.querySelector(".side-dock__content")));
    if (!root) return;
    const property = root.classList.contains("app-shell") ? "--workspace-sidebar-progress" : "--sidebar-details-progress";
    const label = event.target.closest("button")?.getAttribute("aria-label") ?? "sidebar";
    const surface = root.matches(".app-shell") ? root.querySelector<HTMLElement>(".side-dock") : root.matches(".editor-sidebar-dock") ? root : root.querySelector<HTMLElement>(".tools-workspace__catalog, .artifactory-sidebar, .jumpserver__nodes, .session-manager__nav, .terminal-file-layout__tree");
    const parentStyle = surface?.parentElement ? getComputedStyle(surface.parentElement) : null;
    const vertical = parentStyle?.flexDirection === "column" || (parentStyle?.display === "grid" && !parentStyle.gridTemplateColumns.includes(" "));
    const extents: number[] = [];
    const target = label.startsWith("展开") ? 1 : 0;
    const values: number[] = [];
    const start = performance.now();
    const sample = () => {
      if (run !== revision) return;
      values.push(Number.parseFloat(getComputedStyle(root).getPropertyValue(property)));
      const rect = surface?.getBoundingClientRect();
      if (rect) extents.push(vertical ? rect.height : rect.width);
      const elapsed = performance.now() - start;
      if (elapsed < 240 || (Math.abs(values.at(-1)! - target) > 0.001 && elapsed < 1000)) { requestAnimationFrame(sample); return; }
      let report = document.getElementById("motion-report");
      if (!report) { report = document.createElement("output"); report.id = "motion-report"; report.setAttribute("aria-label", "过渡帧证据"); Object.assign(report.style, {position:"fixed",bottom:"0",right:"0",zIndex:"99999",background:"var(--bg-panel)",color:"var(--text-base)",padding:"8px",pointerEvents:"none"}); document.body.append(report); }
      report.textContent = `${label}：中间帧 ${values.filter(value => value > 0 && value < 1).length}，结束进度 ${values.at(-1)?.toFixed(2)}，尺寸采样 ${new Set(extents.map(value => value.toFixed(1))).size}，最终尺寸 ${extents.at(-1)?.toFixed(1)}px，减少动态效果 ${matchMedia("(prefers-reduced-motion: reduce)").matches}`;
    };
    requestAnimationFrame(sample);
  }, true);
}
