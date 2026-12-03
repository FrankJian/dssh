import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { JumpServerWorkspace } from "../../src/jumpserver/JumpServerWorkspace";
import { useTheme } from "../../src/theme/useTheme";
import { useAppPalette } from "../../src/theme/useAppPalette";
import "../../src/theme/global.css";

const query = new URLSearchParams(location.search);
localStorage.setItem("dssh.theme", query.get("theme") ?? "light");
localStorage.setItem("dssh.app.paletteColor", "#6b72c4");
const counters = { nodes: [] as number[], assets: 0, accounts: 0, terminals: 0, logins: 0 };
declare global { interface Window { jumpserverFixture: typeof counters } }
window.jumpserverFixture = counters;
let rootLoads = 0;
let releaseNodes: (() => void) | undefined;
window.addEventListener("fixture:release-nodes", () => releaseNodes?.());
const issue = () => { throw { code: "jumpserver_network", message: "synthetic internal fixture-secret https://user:password@internal.invalid" }; };
mockWindows("main");
mockIPC((command, args) => {
  const identity = { userId: "fixture", username: "fixture", orgId: "fixture-org", generation: "fixture-generation" };
  if (command === "jumpserver_identity") return query.has("login") ? null : identity;
  if (command === "jumpserver_login") {
    counters.logins++;
    if (query.has("unknownLoginError")) throw new Error("synthetic internal fixture-secret");
    return { status: "otpRequired", challengeId: "fixture-challenge" };
  }
  if (command === "jumpserver_verify_otp") {
    if (counters.logins++ === 1) throw { code: "jumpserver_otp_invalid", message: "synthetic internal fixture-secret" };
    return { status: "ready", identity };
  }
  if (command === "jumpserver_list_nodes") {
    const offset = Number((args as { offset?: number } | undefined)?.offset ?? 0);
    counters.nodes.push(offset);
    if (!offset) rootLoads++;
    if (query.has("nodeError") && counters.nodes.length === 1) return issue();
    const result = offset ? { results: [{ id: "node-51", name: "目录 51", key: "51" }], count: 51, hasMore: false }
      : { results: Array.from({ length: 50 }, (_, i) => ({ id: `node-${i + 1}`, name: i === 0 && rootLoads > 1 ? "更新目录 01" : `目录 ${String(i + 1).padStart(2, "0")}`, key: String(i + 1) })), count: 51, hasMore: true };
    if (query.has("slowNodes") && offset === 50) return new Promise(resolve => { releaseNodes = () => resolve(result); });
    return result;
  }
  if (command === "jumpserver_list_assets") {
    counters.assets++;
    if (query.has("assetError") && counters.assets === 1) return issue();
    return { results: [{ id: "asset-1", name: "应用服务器", address: "192.0.2.10", nodeIds: ["node-1"], active: true },
      { id: "asset-disabled", name: "停用服务器", address: "192.0.2.11", nodeIds: [], active: false }], count: 2, hasMore: false };
  }
  if (command === "jumpserver_list_accounts") {
    counters.accounts++;
    if (query.has("accountError") && counters.accounts === 1) return issue();
    return [{ alias: "fixture-root", name: "管理员", username: "root", supported: true }];
  }
  if (command === "jumpserver_open_terminal") { counters.terminals++; return issue(); }
  if (command === "jumpserver_logout") { if (query.has("logoutError")) return issue(); return; }
  return null;
}, { shouldMockEvents: true });

function Fixture() {
  useTheme(); useAppPalette();
  return <JumpServerWorkspace profile={{ id: "fixture-jms", name: "生产资产平台", coreUrl: "https://core.example.test", orgId: "fixture-org", keyId: "", username: "fixture", hasCredential: true, authKind: "password", sshProfileId: null }}
    onBack={() => {}} onCreate={() => {}} onEdit={() => {}} onDelete={() => {}} onTerminal={async () => {}} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
