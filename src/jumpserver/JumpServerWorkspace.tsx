import { WorkspaceLoading } from "../ui/WorkspaceLoading";
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { TerminalSession } from "../models";
import type { JumpServerAccount, JumpServerAsset, JumpServerIdentity, JumpServerNode, JumpServerPage, JumpServerProfile } from "../models/jumpserver";
import { jumpServerIdentity, listJumpServerAccounts, listJumpServerAssets, listJumpServerNodes, logoutJumpServer, openJumpServerTerminal, openJumpServerSshGateway } from "../services/jumpserverService";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Dialog } from "../ui/Dialog";
import { WorkspaceToolbar } from "../ui/WorkspaceToolbar";
import { JumpServerError, jumpServerFailure, type JumpServerFailure } from "./JumpServerError";
import { ConnectionViewToggle, type ConnectionViewMode } from "../ui/ConnectionViewToggle";
import { JumpServerLogin } from "./JumpServerLogin";
import { JumpServerAssetViews } from "./JumpServerAssetViews";
import "./jumpserver.css";

const VIEW_KEY = "dssh.jumpserver.view";
function loadAssetView(): ConnectionViewMode {
  try { const view = localStorage.getItem(VIEW_KEY); return view === "grid" || view === "tree" ? view : "list"; }
  catch { return "list"; }
}

export function JumpServerWorkspace({ profile, loading = false, error, onBack, onCreate, onEdit, onDelete, onTerminal, sidebarVisible = true }: {
  sidebarVisible?: boolean;
  profile: JumpServerProfile | null;
  loading?: boolean;
  error?: string | null;
  onBack: () => void;
  onCreate: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onTerminal: (session: TerminalSession) => Promise<void>;
}) {
  return <section className="jumpserver" aria-label="JumpServer 资产工作台">
    <WorkspaceToolbar label="JumpServer 工作台" identity={<><Icon name="stackedHexagon" width="18" height="18" /><h1 title={profile?.name}>{profile?.name ?? "JumpServer"}</h1></>}>
      <IconButton label="返回连接管理" onClick={onBack}><Icon name="arrowLeft" width="16" height="16" /></IconButton>
    </WorkspaceToolbar>
    {error && <JumpServerError failure={{ summary: "无法加载 JumpServer 连接，请返回连接管理后重试。", code: "jumpserver_profiles_failed" }} />}
    {loading ? <WorkspaceLoading name="JumpServer 连接" /> : profile ?
      <Platform sidebarVisible={sidebarVisible} key={profile.id} profile={profile} onTerminal={onTerminal} onEdit={onEdit} onDelete={onDelete} /> :
      <div className="jumpserver__empty"><Icon name="stackedHexagon" width="28" height="28" />
        <h2>尚未选择 JumpServer 连接</h2><p>从连接管理选择一个平台，或新建 JumpServer 连接后浏览授权资产。</p>
        <Button variant="primary" onClick={onCreate}>新建 JumpServer 连接</Button>
      </div>}
  </section>;
}

function Platform({ profile, onTerminal, onEdit, onDelete, sidebarVisible }: { sidebarVisible: boolean; profile: JumpServerProfile; onTerminal: (s: TerminalSession) => Promise<void>; onEdit: () => void; onDelete: () => void }) {
  const [identity, setIdentity] = useState<JumpServerIdentity | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<JumpServerFailure | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [openingSsh, setOpeningSsh] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  useEffect(() => {
    let live = true;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void jumpServerIdentity(profile.id)
        .then((value) => { if (live && revision === current) { setIdentity(value); setError(null); } })
        .catch((e: unknown) => { if (live && revision === current) setError(jumpServerFailure(e, "无法读取登录状态，请稍后重试。", "jumpserver_identity_failed")); })
        .finally(() => { if (live && revision === current) setChecking(false); });
    };
    const listeners = [
      listen<string>("jumpserver://identity-changed", (e) => { if (live && e.payload === profile.id) refresh(); }),
      listen<string>("jumpserver://logout", (e) => { if (live && e.payload === profile.id) refresh(); }),
    ];
    void Promise.allSettled(listeners).then(() => { if (live) refresh(); });
    return () => {
      live = false;
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => undefined);
    };
  }, [profile.id]);
  async function logout() {
    setLoggingOut(true); setError(null);
    try { await logoutJumpServer(profile.id); setIdentity(null); setConfirmLogout(false); }
    catch (e) { setError(jumpServerFailure(e, "退出登录未完成，请重试。", "jumpserver_logout_failed")); }
    finally { setLoggingOut(false); }
  }
  async function openSsh() {
    if (openingSsh) return;
    setOpeningSsh(true); setError(null);
    try { await onTerminal(await openJumpServerSshGateway(profile.id)); }
    catch (e) { setError(jumpServerFailure(e, "无法打开关联的 SSH 连接，请检查连接配置后重试。", "jumpserver_ssh_failed")); }
    finally { setOpeningSsh(false); }
  }
  return <>
    <div className="jumpserver__platform"><span title={profile.coreUrl}>{profile.coreUrl}</span><span>{identity ? `${identity.username} · ` : ""}组织 {profile.orgId}</span>
      <div className="jumpserver__platform-actions">{identity ? <Button disabled={loggingOut} onClick={() => setConfirmLogout(true)}>退出登录</Button> : <><Button disabled={checking} onClick={onEdit}>编辑连接</Button><Button disabled={checking} onClick={onDelete}>删除连接</Button></>}</div>
    </div>
    {error && !confirmLogout && <JumpServerError failure={error} />}
    {checking ? <p className="jumpserver__empty" role="status">正在读取登录状态…</p> : identity ? <AssetDirectory sidebarVisible={sidebarVisible} key={identity.generation} profile={profile} identity={identity} onTerminal={onTerminal} /> : <>
      <JumpServerLogin profile={profile} onReady={setIdentity} />
      {profile.sshProfileId && <div className="jumpserver__ssh-fallback"><Button disabled={openingSsh} onClick={() => void openSsh()}>{openingSsh ? "正在打开…" : "使用现有 SSH 连接"}</Button>
        <p className="profile-form__hint">沿用已关联的 SSH 配置和密码 / OTP 认证，打开原交互终端；此入口不加载资产目录。</p>
      </div>}
    </>}
    {confirmLogout && <Confirmation title="退出 JumpServer" busy={loggingOut} onCancel={() => setConfirmLogout(false)} onConfirm={() => void logout()}><p>退出“{profile.name}”并关闭所有窗口中属于资产工作台的终端？其中可能有正在运行的命令。保存的密码 / Access Key 不会被删除，单独打开的原 SSH 网关终端不受影响。</p>{error && <JumpServerError failure={error} />}</Confirmation>}
  </>;
}

function AssetDirectory({ profile, identity, onTerminal, sidebarVisible }: { sidebarVisible: boolean; profile: JumpServerProfile; identity: JumpServerIdentity; onTerminal: (s: TerminalSession) => Promise<void> }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [node, setNode] = useState<string | null>(null);
  const [nodes, setNodes] = useState<JumpServerNode[]>([]);
  const [nodeOffset, setNodeOffset] = useState(0);
  const [moreNodes, setMoreNodes] = useState(false);
  const [nodeError, setNodeError] = useState<JumpServerFailure | null>(null);
  const [nodesLoading, setNodesLoading] = useState(true);
  const [nodeRevision, setNodeRevision] = useState(0);
  const [page, setPage] = useState<JumpServerPage<JumpServerAsset> | null>(null);
  const [error, setError] = useState<JumpServerFailure | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<JumpServerAsset | null>(null);
  const [revision, setRevision] = useState(0);
  const [autoConnect, setAutoConnect] = useState(0);
  const [view, setView] = useState<ConnectionViewMode>(loadAssetView);
  function changeView(next: ConnectionViewMode) {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Keep the current view when storage is unavailable. */ }
  }
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const timer = setTimeout(() => { setSearch(query.trim()); setOffset(0); }, 250); return () => clearTimeout(timer); }, [query]);
  useEffect(() => {
    let live = true;
    setNodeError(null); setNodesLoading(true);
    void listJumpServerNodes(profile.id, identity.generation, nodeOffset).then((p) => { if (live) { setNodes((old) => nodeOffset ? [...old, ...p.results.filter((n) => !old.some((o) => o.id === n.id))] : p.results); setMoreNodes(p.hasMore); } })
      .catch((e: unknown) => { if (live) setNodeError(jumpServerFailure(e, "目录加载失败，可继续浏览全部资产。", "jumpserver_nodes_failed")); })
      .finally(() => { if (live) setNodesLoading(false); });
    return () => { live = false; };
  }, [profile.id, identity.generation, nodeOffset, nodeRevision]);
  useEffect(() => {
    let live = true; setLoading(true); setSelected(null); setError(null);
    void listJumpServerAssets(profile.id, identity.generation, search, offset, node).then((p) => { if (live) setPage(p); }).catch((e: unknown) => { if (live) { setPage(null); setError(jumpServerFailure(e, "无法读取授权资产，请重试。", "jumpserver_assets_failed")); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [profile.id, identity.generation, search, offset, node, revision]);
  function selectNode(id: string | null) { setNode(id); setOffset(0); setSelected(null); }
  function refreshDirectory() { setNodeOffset(0); setNodeRevision(r => r + 1); setRevision(r => r + 1); }
  return <div className="jumpserver__directory sidebar-motion" data-sidebar-visible={sidebarVisible} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); searchRef.current?.focus(); } }}>
    <div className="jumpserver__toolbar"><div className="jumpserver__search"><Icon name="search" width="16" height="16" /><input ref={searchRef} aria-label="搜索授权资产" placeholder="搜索服务器名称或地址" maxLength={256} spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />{query && <button className="icon-button" type="button" aria-label="清除搜索" onClick={() => setQuery("")}><Icon name="close" width="14" height="14" /></button>}</div><IconButton label="刷新" busy={loading || nodesLoading} disabled={loading || nodesLoading} onClick={refreshDirectory}><Icon name="refresh" width="16" height="16" /></IconButton><ConnectionViewToggle label="资产显示方式" value={view} onChange={changeView} /></div>
    <div className="jumpserver__body"><nav inert={!sidebarVisible} aria-hidden={!sidebarVisible} className="jumpserver__nodes sidebar-motion-content" aria-label="授权资产目录"><button type="button" className={node === null ? "is-active" : ""} onClick={() => selectNode(null)}><Icon name="server" width="16" height="16" />全部授权资产</button>
      {[...nodes].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true })).map((n) => <button type="button" key={n.id} className={node === n.id ? "is-active" : ""} title={n.name} onClick={() => selectNode(n.id)}><Icon name="folder" width="16" height="16" /><span>{n.name}</span></button>)}
      {moreNodes && !nodeError && <Button disabled={nodesLoading} onClick={() => setNodeOffset((n) => n + 50)}>加载更多目录</Button>}{nodeError && <JumpServerError failure={nodeError}><Button onClick={() => setNodeRevision((r) => r + 1)}>重试加载目录</Button></JumpServerError>}
    </nav><div className="jumpserver__assets">
      {error && <JumpServerError failure={error}><Button onClick={() => setRevision((r) => r + 1)}>重试加载资产</Button></JumpServerError>}
      <div className="jumpserver__asset-scroll" aria-busy={loading}>
        {loading ? <p className="jumpserver__empty" role="status">正在加载授权资产…</p> : !error && page?.results.length ?
          <JumpServerAssetViews assets={page.results} nodes={nodes} view={view} selectedId={selected?.id}
            onSelect={(asset) => { setSelected(asset); setAutoConnect(0); }}
            onConnect={(asset) => { setSelected(asset); setAutoConnect((n) => n + 1); }} /> :
          !error && <p className="jumpserver__empty">{search ? "没有匹配的授权资产。" : "当前目录没有授权资产。"}</p>}
      </div>
      <div className="jumpserver__pagination"><span>{loading ? "查询中" : `本页 ${page?.results.length ?? 0} 项${page?.count != null ? ` / 共 ${page.count} 项` : ""}`} · 当前用户授权范围</span><Button disabled={loading || offset === 0} onClick={() => setOffset((n) => Math.max(0, n - 50))}>上一页</Button><Button disabled={loading || !!error || !page?.hasMore} onClick={() => setOffset((n) => n + 50)}>下一页</Button></div>
      {selected && !loading && !error ? <AccountPicker key={selected.id} profile={profile} identity={identity} asset={selected} autoConnect={autoConnect} onTerminal={onTerminal} /> : <p className="jumpserver__selection">选择服务器后查看授权账号。仅开放 SSH 终端；SFTP、主机工具和转发需单独适配。</p>}
    </div></div>
  </div>;
}

function AccountPicker({ profile, identity, asset, autoConnect, onTerminal }: { profile: JumpServerProfile; identity: JumpServerIdentity; asset: JumpServerAsset; autoConnect: number; onTerminal: (s: TerminalSession) => Promise<void> }) {
  const [accounts, setAccounts] = useState<JumpServerAccount[]>([]);
  const [accountRevision, setAccountRevision] = useState(0);
  const [alias, setAlias] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<JumpServerFailure | null>(null);
  const autoHandled = useRef(-1);
  const selectRef = useRef<HTMLSelectElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true; let live = true;
    setLoading(true); setError(null); setAccounts([]); setAlias("");
    void listJumpServerAccounts(profile.id, identity.generation, asset.id).then((list) => { if (live) { setAccounts(list); const valid = list.filter((a) => a.supported); setAlias(valid.length === 1 ? valid[0].alias : ""); } })
      .catch((e: unknown) => { if (live) setError(jumpServerFailure(e, "无法读取授权账号，请重试。", "jumpserver_accounts_failed")); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; mounted.current = false; };
  }, [profile.id, identity.generation, asset.id, accountRevision]);
  async function connect(selectedAlias = alias) {
    if (busy || !selectedAlias) return;
    setBusy(true); setError(null);
    try {
      const session = await openJumpServerTerminal({ profileId: profile.id, generation: identity.generation, assetId: asset.id, assetName: asset.name, accountAlias: selectedAlias, accountLabel: accounts.find((a) => a.alias === selectedAlias)?.username || selectedAlias });
      // The terminal exists now; always hand it to the workbench, including fast navigation.
      await onTerminal(session);
    } catch (e) { if (mounted.current) setError(jumpServerFailure(e, "无法打开资产终端，请检查登录状态和资产授权后重试。", "jumpserver_terminal_failed")); }
    finally { if (mounted.current) setBusy(false); }
  }
  useEffect(() => {
    if (autoConnect <= 0) { autoHandled.current = -1; return; }
    if (loading || autoHandled.current === autoConnect) return;
    autoHandled.current = autoConnect;
    const valid = accounts.filter((a) => a.supported);
    if (valid.length === 1) void connect(valid[0].alias);
    else selectRef.current?.focus();
  });
  return <form className="jumpserver__account" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
    <strong title={asset.name}>{asset.name}</strong>
    {loading ? <span role="status">正在读取授权账号…</span> : <><label htmlFor="jumpserver-account">账号</label><select ref={selectRef} id="jumpserver-account" aria-label="资产授权账号" value={alias} disabled={busy} onChange={(e) => setAlias(e.target.value)}><option value="">请选择账号</option>{accounts.map((a) => <option key={a.alias} value={a.alias} disabled={!a.supported}>{a.name} · {a.username}{!a.supported ? "（需官方 Web）" : ""}</option>)}</select><Button variant="primary" type="submit" disabled={busy || !alias}>{busy ? "正在打开…" : "连接终端"}</Button>{accounts.length === 0 && !error && <span>无授权账号</span>}</>}
    {error && <JumpServerError failure={error}>{accounts.length === 0 && !loading ? <Button onClick={() => setAccountRevision(r => r + 1)}>重试加载账号</Button> : null}</JumpServerError>}
  </form>;
}

function Confirmation({ title, busy, children, onCancel, onConfirm }: { title: string; busy: boolean; children: React.ReactNode; onCancel: () => void; onConfirm: () => void }) {
  return <Dialog title={title} className="jumpserver__confirm" busy={busy} onClose={onCancel} initialFocusSelector="[data-cancel]"
    footer={<><Button data-cancel disabled={busy} onClick={onCancel}>取消</Button><Button variant="danger" disabled={busy} onClick={onConfirm}>{busy ? "正在处理…" : "退出登录"}</Button></>}>{children}</Dialog>;
}
