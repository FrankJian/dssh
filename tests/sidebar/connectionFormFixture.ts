import { emptyRdpProfile } from "../../src/models/rdp";

/** Synthetic profile store; only active for connection-form browser QA. */
export function connectionFormFixture(query: URLSearchParams) {
  if (!query.has("connectionFormQA")) return null;
  const common = { folder: "工程/开发", tags: ["开发"], favorite: false, description: "合成说明", createdAt: "1", updatedAt: "1" };
  const ssh = { ...common, host: "server.example.test", port: 2222, username: "fixture", authMethod: { type: "password" }, icon: "server" };
  const lists: Record<string, Record<string, unknown>[]> = {
    list_ssh_profiles: [{ ...ssh, id: "form-ssh", name: "QA SSH", connectionType: "ssh" }, { ...ssh, id: "form-sftp", name: "QA SFTP", connectionType: "sftp" }],
    list_rdp_profiles: [{ ...emptyRdpProfile(), ...common, id: "form-rdp", name: "QA RDP", host: "desktop.example.test", username: "fixture", hasPassword: true }],
    list_smb_profiles: [{ ...common, id: "form-smb", name: "QA SMB", sharePath: "smb://server.example.test/share", driveLetter: "Z" }],
    list_jumpserver_profiles: [{ folder: common.folder, id: "form-jms", name: "QA JumpServer", coreUrl: "https://core.example.test", keyId: "", orgId: "fixture-org", hasCredential: true, authKind: "password", username: "fixture", sshProfileId: "form-ssh" }],
  };
  const destinations: Record<string, string> = {
    create_ssh_profile: "list_ssh_profiles", update_ssh_profile: "list_ssh_profiles", clone_ssh_profile: "list_ssh_profiles",
    save_rdp_profile: "list_rdp_profiles", save_smb_profile: "list_smb_profiles", save_jumpserver_profile: "list_jumpserver_profiles",
  };
  let sequence = 0;
  return (command: string, args: Record<string, unknown> | undefined) => {
    if (lists[command]) return { value: structuredClone(lists[command]) };
    const destination = destinations[command];
    if (!destination) return null;
    const request = args?.request as Record<string, unknown> | undefined;
    const draft = (command === "save_smb_profile" ? args?.profile : request?.profile ?? request) as Record<string, unknown>;
    const sourceId = args?.sourceId ?? request?.cloneSourceId;
    const source = lists[destination].find(profile => profile.id === (sourceId || draft.id));
    // Capture contract fields only; no credential values are recorded or returned.
    document.documentElement.dataset.connectionSave = JSON.stringify({ command, id: draft.id, sourceId, name: draft.name,
      host: draft.host, port: draft.port, connectionType: draft.connectionType, folder: draft.folder,
      sharePath: draft.sharePath, driveLetter: draft.driveLetter, coreUrl: draft.coreUrl, username: draft.username, sshProfileId: draft.sshProfileId,
      passwordAction: (request?.password as { action?: string } | undefined)?.action,
      hasSecret: Boolean(draft.secret), hasPassword: Boolean((draft.authMethod as { secretRef?: string } | undefined)?.secretRef),
    });
    if (query.has("connectionSaveFailure")) throw { code: "storage_error", message: "synthetic internal fixture-secret" };
    const saved: Record<string, unknown> = { ...source, ...draft, id: draft.id || `form-saved-${++sequence}` };
    delete saved.secret;
    if (destination === "list_ssh_profiles") saved.authMethod = { type: "password" };
    const index = lists[destination].findIndex(profile => profile.id === saved.id);
    if (index < 0) lists[destination].push(saved); else lists[destination][index] = saved;
    return { value: saved };
  };
}
