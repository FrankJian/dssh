import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { SshProfile } from "../../src/models";
import { useProfiles } from "../../src/ssh/useProfiles";
import { profileToDraft } from "../../src/ssh/profileTypes";

const query = new URLSearchParams(location.search);
let profiles: SshProfile[] = ["a", "b"].map(id => ({ id, name: `SSH ${id}`, host: `${id}.example.test`, port: 22, username: "fixture", authMethod: { type: "password" }, favorite: false, icon: "ssh", tags: ["旧标签"], createdAt: "1", updatedAt: "1" }));
const template = structuredClone(profiles[0]);
let reads = 0;
let release: (() => void) | undefined;
let releaseNewer: (() => void) | undefined;
let releaseCreate: (() => void) | undefined;
window.addEventListener("fixture:release-profiles", () => release?.());
window.addEventListener("fixture:release-newer", () => releaseNewer?.());
window.addEventListener("fixture:release-create", () => releaseCreate?.());
mockWindows("main");
mockIPC((command, args) => {
  const data = args as Record<string, unknown> | undefined;
  if (command === "list_ssh_profiles") {
    document.documentElement.dataset.reads = String(++reads);
    const snapshot = structuredClone(profiles);
    if ((query.has("race") && reads === 2) || (query.has("initialPending") && reads === 1)) return new Promise((resolve, reject) => { release = () => {
      if (query.has("oldError")) reject({ code: "storage_error", message: "synthetic old error" }); else resolve(snapshot);
      document.documentElement.dataset.released = "true";
    }; });
    if (query.has("bothPending") && reads === 3) return new Promise(resolve => { releaseNewer = () => resolve(snapshot); });
    return query.has("newer") && reads >= 3 ? snapshot.map(profile => ({ ...profile, name: `${profile.name} refreshed` })) : snapshot;
  }
  if (command === "delete_ssh_profile") { profiles = profiles.filter(profile => profile.id !== data?.id); return; }
  if (command === "create_ssh_profile" || command === "clone_ssh_profile") {
    const profile = { ...profiles[0], ...(data?.request as Partial<SshProfile>), id: "new", updatedAt: "2" };
    if (query.has("pendingCreate")) {
      document.documentElement.dataset.createPending = "true";
      return new Promise(resolve => { releaseCreate = () => { profiles = [profile, ...profiles]; resolve(structuredClone(profile)); }; });
    }
    profiles = [profile, ...profiles]; return structuredClone(profile);
  }
  if (command === "update_ssh_profile" || command === "set_ssh_profile_favorite") {
    const request = (data?.request ?? data) as Partial<SshProfile>;
    profiles = profiles.map(profile => profile.id === request.id ? { ...profile, ...request, updatedAt: "2" } : profile);
    return structuredClone(profiles.find(profile => profile.id === request.id));
  }
  if (command === "rename_ssh_tag") {
    profiles = profiles.map(profile => ({ ...profile, tags: ["新标签"], updatedAt: "2" })); return structuredClone(profiles);
  }
  return null;
}, { shouldMockEvents: true });

function Fixture() {
  const state = useProfiles();
  const revisions = useRef(0);
  useEffect(() => { document.documentElement.dataset.revisions = String(++revisions.current); }, [state.profiles]);
  return <main>
    <button onClick={() => void state.reloadProfiles()}>刷新配置</button>
    <button onClick={() => void state.deleteProfile("a")}>删除首项</button>
    <button onClick={() => void state.updateProfile("a", { ...profileToDraft(state.profiles[0]), name: "修改后的 SSH" })}>修改首项</button>
    <button onClick={() => void state.createProfile({ ...profileToDraft(state.profiles[0] ?? template), name: "新建 SSH" })}>新建连接</button>
    <button onClick={() => void state.createProfile({ ...profileToDraft(state.profiles[0]), name: "克隆 SSH" }, "a")}>克隆连接</button>
    <button onClick={() => void state.toggleFavorite("a")}>收藏</button>
    <button onClick={() => void state.renameTag("旧标签", "新标签")}>重命名标签</button>
    <output aria-label="配置状态">{JSON.stringify({ profiles: state.profiles, loading: state.isLoading, selected: state.selectedProfileId, error: state.errorMessage })}</output>
  </main>;
}
const root = createRoot(document.getElementById("root")!);
window.addEventListener("fixture:unmount", () => root.unmount());
root.render(<Fixture />);
