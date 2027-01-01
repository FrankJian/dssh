import { flushAgentAttention } from "../terminal/agentAttentionStore";
import { useAgentAttention } from "../terminal/useAgentAttention";
import { AgentAttentionNotices } from "../terminal/AgentAttentionNotices";
import type {DatabaseWorkspaceHandle} from "../database/workspaceBridge";
import { switchWorkspaceRoot } from "../editor/switchWorkspaceRoot";
import { emit } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { reuseEmptyEditorWorkspace } from "../editor/reuseEmptyWorkspace";
import { useSidebarDetails } from "./useSidebarDetails";
import { editorWorkspaceLabels } from "../editor/workspaceLabels";
import { initialEditorFile, editorRestoreRequest, readEditorWorkspaceReferences, readEditorFolderLayout, storeEditorFolderLayout, EDITOR_WORKSPACES_KEY, type EditorLayoutReference, type EditorWorkspaceReference } from "../editor/layoutReferences";
import { editorBaseName, canReuseEditorWorkspace } from "../editor/editorPaths";
import { useApplicationExit } from "../editor/useApplicationExit";
import { prepareEditorWindowClose } from "../editor/closeWorkspace";
import { isEditorImage } from "../editor/fileTypes";
import { transferEditorWorkspace } from "../editor/transferWorkspace";
import type { EditorWorkbenchHandle } from "../editor/EditorWorkbench";
import { openEditorWorkspace, closeEditorWorkspace, detachEditorWorkspace, editorHandoffReady, waitEditorHandoff, finishEditorHandoff } from "../services/editorService";
import type { FileSource } from "../models/editor";
import { chooseLocalEditorPath } from "../editor/localEntry";
import { exportCommandOutputs, importCommandOutputs } from "../terminal/commandOutputStore";
import { takeTerminalCommandOutputs } from "../services/workspaceService";
import { TOOL_CATALOG, type ToolId } from "../tools/catalog";
import { navigationActivityFallback } from "./navigationPreferences";
import { useNavigationIcons } from "./useNavigationIcons";
import { connectionActionPaletteItems, connectionGroupPaletteItems, connectionSearchKeywords, type ConnectionGroupRequest } from "./connectionPalette";
import { renameConnectionFolder } from "../services/sshProfileService";
import { findSftpTerminal, isOpenSshTerminal } from "./sftpTerminal";
import { isJumpServerSource, type JumpServerProfile } from "../models/jumpserver";
import { useJumpServerProfiles } from "../jumpserver/useJumpServerProfiles";
import { JumpServerDeleteDialog } from "../jumpserver/JumpServerDeleteDialog";
import { deleteJumpServerProfile } from "../services/jumpserverService";
import { reconcileWorkspaceTabFocus } from "./workspaceTabFocus";
import { useRdp } from "../rdp/useRdp";
import { RdpConnectDialog } from "../rdp/RdpConnectDialog";
import { RdpSessionList } from "../rdp/RdpSessionList";
import type { RdpProfile } from "../models/rdp";
import type { SmbProfile } from "../models/smb";
import { smbConnectionProfile, supportsSmb } from "../models/smb";
import { SmbDeleteDialog } from "../smb/SmbDeleteDialog";
import { listSmbProfiles, saveSmbProfile, deleteSmbProfile, mapSmbProfile, unmapSmbProfile } from "../services/smbService";
import { isRdpProfile, isJumpServerProfile, isSmbProfile, jumpServerConnectionProfile, type ConnectionProfile } from "../ssh/connectionTypes";
import { startRdpSession, closeRdpSession, focusRdpSession, saveRdpProfile, deleteRdpProfile } from "../services/rdpService";
import { RdpDeleteDialog } from "../rdp/RdpDeleteDialog";
import "../rdp/rdp.css";
import { openBrowser, closeBrowserTab, detachBrowserTab, renameBrowserTab } from "../services/browserService";
import { useBrowserTabs } from "../browser/useBrowserTabs";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import type { Update } from "@tauri-apps/plugin-updater";
import { useAssistantDock } from "./useAssistantDock";
import { useAiChat } from "../ai/useAiChat";
import { useAiConfig } from "../ai/useAiConfig";
import { readImageDataUrl } from "../services/configService";
import {
  onHostKeyChanged,
  onHostKeyPrompt,
  onSshAuthPrompt,
  onSshAuthPromptClosed,
  onSshTransportStatus,
  respondHostKeyPrompt,
  respondSshAuthPrompt,
  type HostKeyPromptEvent,
  type HostKeyChangedEvent,
  type SshAuthPromptEvent,
} from "../services/sshSessionService";
import type { S3Profile, SshProfile, TerminalSession, TerminalSize } from "../models";
import { DeleteS3ProfileDialog } from "../s3/DeleteS3ProfileDialog";
import type { S3ProfileDraft, S3ProfileEditorMode } from "../s3/profileTypes";
import { useS3Profiles } from "../s3/useS3Profiles";
import { SETTINGS_CATEGORIES, type SettingsCategory } from "../settings/settingsCategories";
import { useEditorSettings } from "../settings/useEditorSettings";
import { useTerminalSettings } from "../settings/useTerminalSettings";
import { checkForStartupUpdate } from "../services/appUpdateService";
import { profileIconName, sftpConnectionIconName } from "../ssh/profileIcons";
import { DeleteSshProfileDialog } from "../ssh/DeleteSshProfileDialog";
import { SessionTree, type SessionNode } from "../ssh/SessionTree";
import { HostKeyPrompt } from "../ssh/HostKeyPrompt";
import { HostKeyChangedDialog } from "../ssh/HostKeyChangedDialog";
import { SshAuthPrompt } from "../ssh/SshAuthPrompt";
import { useProfiles } from "../ssh/useProfiles";
import { useRecentConnections } from "../ssh/useRecentConnections";
import { PaneGrid } from "../terminal/PaneGrid";
import { TerminalFileLayout } from "../terminal/TerminalFileLayout";
import { TerminalWorkspace } from "../terminal/TerminalWorkspace";
import { TerminalSessionMenu } from "../terminal/TerminalSessionMenu";
import { TerminalTransferNotice } from "../terminal/TerminalTransferNotice";
import { TerminalTransferConflictDialog } from "../terminal/TerminalTransferConflictDialog";
import { focusTerminalSession, releaseTerminal, restoreTerminalSnapshot, terminalSize } from "../terminal/terminalInstances";
import { paneSessionIds, usePaneLayout, type SplitDir } from "../terminal/usePaneLayout";
import { useTerminalSessions } from "../terminal/useTerminalSessions";
import { CommandCompletionNotices, type CommandCompletionNoticeHandle } from "../terminal/CommandCompletionNotices";
import { useTerminalCloseGuard } from "../terminal/useTerminalCloseGuard";
import { defaultSshTerminalTitle } from "../terminal/terminalTitle";
import { jumpServerSftpTarget, type JumpServerSftpTarget } from "../terminal/terminalTarget";
import { supportsTerminalWallpaperGlass } from "../terminal/wallpaperGlass";
import { useTheme } from "../theme/useTheme";
import { useWindowMaterial } from "../theme/useWindowMaterial";
import { useAppPalette } from "../theme/useAppPalette";
import { Icon } from "../ui/Icon";
import { ToastHost, toast } from "../ui/ToastHost";
import { WindowControls } from "../ui/WindowControls";
import { isMacOS, isWindows } from "../platform";
import {
  ActivityBar,
  type ActivityId,
  type RightPanelId,
} from "./ActivityBar";
import { AppLayout } from "./AppLayout";
import { CommandPalette, type PaletteItem } from "./CommandPalette";
import {databasePaletteItems,loadPaletteCatalog,mergeDatabaseObjectGroups,paletteConnectionAvailable,searchPaletteCatalog,type DatabasePaletteSource} from "../database/databasePalette";
import {databaseSessionId} from "../database/workspaceBridge";
import * as databaseApi from "../services/database";
import {
  cycleItem,
  formatShortcut,
  getShortcutBinding,
  getShortcutDefinitions,
  isCommandPaletteShortcut,
  isFocusModeExitShortcut,
  isLockAppShortcut,
  isTerminalFullscreenShortcut,
  type ShortcutId,
} from "./shortcuts";
import { useActionShortcuts } from "./useActionShortcuts";
import { useWorkspace } from "./useWorkspace";
import { reconcileWorkspaceTabOrder, terminalTabConnection } from "./workspaceTabOrder";
import { UpdateNotification } from "./UpdateNotification";
import { useDetachedWorkspaces } from "./useDetachedWorkspaces";
import { workspaceSessionIds, type DetachedWorkbench } from "../models/workspace";
import { AppLockScreen } from "./AppLockScreen";
import { useAppLock } from "./useAppLock";
import { WorkspaceTabStrip, type WorkspaceTabItem } from "./WorkspaceTabStrip";
import type { ProfileDraft, ProfileEditorMode } from "../ssh/profileTypes";
import type { DetachedWorkspace } from "../models";
import {
  getDetachedWorkspace,
  discardDetachedWorkspace,
  updateDetachedWorkbench,
  openDetachedDatabaseWorkspace,
  openDetachedSftpWorkspace,
  openDetachedTerminalWorkspace,
} from "../services/workspaceService";

import { Button } from "../ui/Button";
import { lazyFeature } from "../ui/lazyFeature";

const BrowserWindow = lazyFeature("浏览器", async () => ({ default: (await import("../browser/BrowserWindow")).BrowserWindow }));
const BrowserWorkspace = lazyFeature("浏览器", async () => ({ default: (await import("../browser/BrowserWindow")).BrowserWorkspace }));
const SessionManager = lazyFeature("连接管理", async () => ({ default: (await import("../ssh/SessionManager")).SessionManager }));
const ToolsWorkspace = lazyFeature("工具", async () => ({ default: (await import("../tools/ToolsWorkspace")).ToolsWorkspace }));
const SftpConnectionSidebar = lazyFeature("SFTP 连接", async () => ({ default: (await import("../sftp/SftpConnectionSidebar")).SftpConnectionSidebar }));
const S3ProfileSidebar = lazyFeature("S3 连接", async () => ({ default: (await import("../s3/S3ProfileSidebar")).S3ProfileSidebar }));
const S3ProfileEditor = lazyFeature("S3 配置", async () => ({ default: (await import("../s3/S3ProfileEditor")).S3ProfileEditor }));
const JumpServerProfileEditor = lazyFeature("JumpServer 配置", async () => ({ default: (await import("../jumpserver/JumpServerProfileEditor")).JumpServerProfileEditor }));
const RdpProfileEditor = lazyFeature("RDP 配置", async () => ({ default: (await import("../rdp/RdpProfileEditor")).RdpProfileEditor }));
const SmbProfileEditor = lazyFeature("SMB 配置", async () => ({ default: (await import("../smb/SmbProfileEditor")).SmbProfileEditor }));
const PortForwardDialog = lazyFeature("端口转发", async () => ({ default: (await import("../terminal/PortForwardDialog")).PortForwardDialog }));
const EditorWorkbench = lazyFeature("编辑器", async () => ({ default: (await import("../editor/EditorWorkbench")).EditorWorkbench }));
const SettingsDialog = lazyFeature("设置", async () => ({ default: (await import("../settings/SettingsDialog")).SettingsDialog }));
const FileBrowser = lazyFeature("文件管理", async () => ({ default: (await import("../sftp/FileBrowser")).FileBrowser }));
const RemoteFileEditor = lazyFeature("文件编辑器", async () => ({ default: (await import("../sftp/RemoteFileEditor")).RemoteFileEditor }));
const RemoteFileTree = lazyFeature("远程文件列表", async () => ({ default: (await import("../sftp/RemoteFileTree")).RemoteFileTree }));
const LocalFileTree = lazyFeature("本地文件列表", async () => ({ default: (await import("../sftp/LocalFileTree")).LocalFileTree }));
const AiChat = lazyFeature("AI 助手", async () => ({ default: (await import("../ai/AiChat")).AiChat }));
const AiConfigModal = lazyFeature("AI 配置", async () => ({ default: (await import("../ai/AiConfigModal")).AiConfigModal }));
const HostToolsPanel = lazyFeature("主机工具", async () => ({ default: (await import("../hosttools/HostToolsPanel")).HostToolsPanel }));
const S3Workspace = lazyFeature("对象存储", async () => ({ default: (await import("../s3/S3Workspace")).S3Workspace }));
const ArtifactoryWorkspace = lazyFeature("Artifactory", async () => ({ default: (await import("../artifactory/ArtifactoryWorkspace")).ArtifactoryWorkspace }));
const ApiWorkspace = lazyFeature("API 测试", () => import("../api/ApiWorkspace"));
const DatabaseWorkspace = lazyFeature("数据库", async () => ({ default: (await import("../database/DatabaseWorkspace")).DatabaseWorkspace }));
const JumpServerWorkspace = lazyFeature("JumpServer", async () => ({ default: (await import("../jumpserver/JumpServerWorkspace")).JumpServerWorkspace }));
const ProfileEditor = lazyFeature("连接配置", async () => ({ default: (await import("../ssh/ProfileEditor")).ProfileEditor }));

interface EditorState {
  mode: ProfileEditorMode;
  profile: SshProfile | null;
  initialTags?: string[];
  initialFolder?: string;
  initialConnectionType?: "ssh" | "sftp";
}

interface S3EditorState {
  mode: S3ProfileEditorMode;
  profile: S3Profile | null;
}

interface ForwardTarget {
  sessionId: string;
  profile: SshProfile;
}

const RIGHT_PANEL_KEY = "dssh.rightPanel";
const RIGHT_PANEL_WIDTH_KEY = "dssh.hosttools.panelWidth";
const SESSIONS_PANEL_WIDTH_KEY = "dssh.ssh.panelWidth";
const S3_PANEL_WIDTH_KEY = "dssh.s3.panelWidth";
const RIGHT_PANEL_WIDTH_DEFAULT = 360;
const SIDE_PANEL_WIDTH_DEFAULT = 288;
const AI_SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  "appearance",
  "terminal",
  "editor",
  "shortcuts",
  "security",
  "s3",
  "ai",
  "config",
  "about",
];

function isAiSettingsCategory(value: unknown): value is SettingsCategory {
  return typeof value === "string" && AI_SETTINGS_CATEGORIES.includes(value as SettingsCategory);
}

function isAiThemeMode(value: unknown): value is "dark" | "light" | "system" {
  return value === "dark" || value === "light" || value === "system";
}

function aiStringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function loadPanelWidth(key: string, fallback: number): number {
  const raw = localStorage.getItem(key);
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadRightPanel(): RightPanelId | null {
  const raw = localStorage.getItem(RIGHT_PANEL_KEY);
  return raw === "assistant" || raw === "hosttools" ? raw : null;
}

// Show process-wide SSH prompts in one workbench, even while the app is in the background.
async function isPromptWindow() {
  const windows = (await getAllWindows()).filter((window) => window.label === "main" || window.label.startsWith("detached-"));
  const focused = await Promise.all(windows.map(async (window) => await window.isFocused() ? window.label : null));
  const owner = focused.find(Boolean) ?? windows.find((window) => window.label === "main")?.label ?? windows[0]?.label;
  return owner === getCurrentWindow().label;
}

function MainApp({ initialWorkspace }: { initialWorkspace?: DetachedWorkspace }) {
  const windowLabel = getCurrentWindow().label;
  const initialState = useRef<DetachedWorkbench>(initialWorkspace?.workbench ?? {
    sessionIds: initialWorkspace?.terminal?.sessionIds ?? [],
    runningSessionIds: initialWorkspace?.terminal?.runningSessionIds,
    layouts: initialWorkspace?.terminal?.layout ? [initialWorkspace.terminal.layout] : [],
    terminalNames: initialWorkspace?.terminal && !initialWorkspace.terminal.autoTitle
      ? { [initialWorkspace.terminal.tabSessionId]: initialWorkspace.title } : {},
    paneNames: {}, terminalSnapshots: initialWorkspace?.terminal?.terminalSnapshots ?? {},
    sftpTabs: initialWorkspace?.sftp ? [{ id: `sftp:${initialWorkspace.sftp.profileId}`, profileId: initialWorkspace.sftp.profileId,
      title: initialWorkspace.title.replace(/^SFTP · /, ""), asset: initialWorkspace.sftp.asset,
      remotePath: initialWorkspace.sftp.remotePath, localPath: initialWorkspace.sftp.localPath }] : [],
    tabOrder: [], s3ProfileIds: [],
  }).current;
  const closingWindowRef = useRef(false);

  const [activeActivity, setActiveActivity] = useState<ActivityId>("sessions");
  const [toolId, setToolId] = useState<ToolId>("json-format");
  const [apiVisited, setApiVisited] = useState(false);
  const [toolsVisited, setToolsVisited] = useState(false);
  const [databaseVisited, setDatabaseVisited] = useState(false);
  const [databaseHandoffId,setDatabaseHandoffId]=useState<string|null>(()=>initialWorkspace?.workbench?.databaseHandoffId??null);
  const [databaseHandoffError,setDatabaseHandoffError]=useState("");
  const databaseWorkspace=useRef<DatabaseWorkspaceHandle|null>(null);
  const [databaseWorkspaceReady,setDatabaseWorkspaceReady]=useState(false);
  const captureDatabaseWorkspace=useCallback((handle:DatabaseWorkspaceHandle|null)=>{databaseWorkspace.current=handle;setDatabaseWorkspaceReady(!!handle);},[]);
  const databaseHandoffStarted=useRef<string|null>(null);
  const [databaseTabs,setDatabaseTabs]=useState<WorkspaceTabItem[]>([]);
  const databasePaletteEpoch=useRef(0);
  const [databasePalette,setDatabasePalette]=useState<DatabasePaletteSource|null>(null);
  const [databasePaletteEngineInfos,setDatabasePaletteEngineInfos]=useState<import("../models/database").DatabaseEngineInfo[]>([]);
  const receiveDatabaseTabs=useCallback((tabs:WorkspaceTabItem[])=>setDatabaseTabs(current=>JSON.stringify(current)===JSON.stringify(tabs)?current:tabs),[]);
  const [rightPanel, setRightPanel] = useState<RightPanelId | null>(() => loadRightPanel());
  const [navigationIcons, setNavigationIcons] = useNavigationIcons();
  const connectionGroupSequence = useRef(0);
  const [connectionGroupRequest, setConnectionGroupRequest] = useState<ConnectionGroupRequest | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [rdpEditor, setRdpEditor] = useState<{ profile: RdpProfile | null; initialTags?: string[]; initialFolder?: string; clone?: boolean } | null>(null);
  const [rdpConnectTarget, setRdpConnectTarget] = useState<RdpProfile | null>(null);
  const [rdpDeleteTarget, setRdpDeleteTarget] = useState<RdpProfile | null>(null);
  const [smbProfiles, setSmbProfiles] = useState<SmbProfile[]>([]);
  const [smbEditor, setSmbEditor] = useState<{ profile: SmbProfile | null; clone?: boolean; initialTags?: string[]; initialFolder?: string } | null>(null);
  const [smbDeleteTarget, setSmbDeleteTarget] = useState<SmbProfile | null>(null);
  const [s3EditorState, setS3EditorState] = useState<S3EditorState | null>(null);
  const [sshProfileDeleteTarget, setSshProfileDeleteTarget] = useState<SshProfile | null>(null);
  const [s3ProfileDeleteTarget, setS3ProfileDeleteTarget] = useState<S3Profile | null>(null);
  const [s3TabProfileIds, setS3TabProfileIds] = useState<string[]>(initialState.s3ProfileIds);
  const [activeS3ProfileId, setActiveS3ProfileId] = useState<string | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardTarget | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory | undefined>(undefined);
  const [isAiConfigOpen, setIsAiConfigOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [hostKeyPrompts, setHostKeyPrompts] = useState<HostKeyPromptEvent[]>([]);
  const [hostKeyChanges, setHostKeyChanges] = useState<HostKeyChangedEvent[]>([]);
  const [sshAuthPrompts, setSshAuthPrompts] = useState<SshAuthPromptEvent[]>([]);
  const cancelledAuthProfiles = useRef(new Set<string>());
  const [startupUpdate, setStartupUpdate] = useState<Update | null>(null);
  const reconnectingProfiles = useRef(new Set<string>());
  const [zenMode, setZenMode] = useState<boolean>(
    () => localStorage.getItem("dssh.zenMode") === "true",
  );
  const [terminalFullscreenPaneId, setTerminalFullscreenPaneId] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("dssh.zenMode", String(zenMode));
  }, [zenMode]);

  // This service is a no-op unless the opt-in setting is enabled. Update
  // failures stay silent here: a startup network error should not block SSH
  // work. The About page remains available for a manual check with details.
  useEffect(() => {
    if (initialWorkspace) return;
    let cancelled = false;
    void checkForStartupUpdate()
      .then((update) => {
        if (!cancelled && update) {
          setStartupUpdate(update);
        }
      })
      .catch(() => {
        // An unavailable update endpoint is non-fatal during application start.
      });
    return () => {
      cancelled = true;
    };
  }, [initialWorkspace]);

  // Keyboard-interactive challenges are typically OTP/MFA prompts. Queue them
  // because independent profiles may begin connecting at the same time.
  useEffect(() => {
    const closedPromise = onSshAuthPromptClosed((event) => {
      setSshAuthPrompts((current) => current.filter((item) => item.promptId !== event.promptId));
    });
    const promptPromise = onSshAuthPrompt(async (event) => {
      if (!await isPromptWindow()) return;
      if (cancelledAuthProfiles.current.has(event.profileId)) {
        void respondSshAuthPrompt(event.promptId, null).catch(() => undefined);
        return;
      }
      setSshAuthPrompts((current) =>
        current.some((item) => item.promptId === event.promptId) ? current : [...current, event],
      );
    });
    return () => {
      void promptPromise.then((unlisten) => unlisten());
      void closedPromise.then((unlisten) => unlisten());
    };
  }, []);
  const aiConfig = useAiConfig();
  const assistantDock = useAssistantDock();
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() =>
    loadPanelWidth(RIGHT_PANEL_WIDTH_KEY, RIGHT_PANEL_WIDTH_DEFAULT),
  );
  const [sessionsPanelWidth, setSessionsPanelWidth] = useState<number>(() =>
    loadPanelWidth(SESSIONS_PANEL_WIDTH_KEY, SIDE_PANEL_WIDTH_DEFAULT),
  );
  const [s3PanelWidth, setS3PanelWidth] = useState<number>(() =>
    loadPanelWidth(S3_PANEL_WIDTH_KEY, SIDE_PANEL_WIDTH_DEFAULT),
  );

  useEffect(() => {
    localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(rightPanelWidth));
  }, [rightPanelWidth]);
  useEffect(() => {
    localStorage.setItem(SESSIONS_PANEL_WIDTH_KEY, String(sessionsPanelWidth));
  }, [sessionsPanelWidth]);
  useEffect(() => {
    localStorage.setItem(S3_PANEL_WIDTH_KEY, String(s3PanelWidth));
  }, [s3PanelWidth]);
  useEffect(() => {
    if (rightPanel) {
      localStorage.setItem(RIGHT_PANEL_KEY, rightPanel);
    } else {
      localStorage.removeItem(RIGHT_PANEL_KEY);
    }
  }, [rightPanel]);
  useEffect(() => {
    // Hiding a navigation entry must not make an already-open SQL tab unreachable.
    if(activeActivity==="database"&&databaseTabs.length)return;
    const fallback = navigationActivityFallback(activeActivity, navigationIcons);
    if (fallback) {
      setActiveActivity(fallback);
    }
  }, [activeActivity, navigationIcons,databaseTabs.length]);

  const { setThemeMode, themeMode } = useTheme();
  const { paletteColor, setPaletteColor, palettePreset, setPalettePreset } = useAppPalette();
  const appLock = useAppLock();
  const aiChat = useAiChat(windowLabel, rightPanel === "assistant" && appLock.status?.locked === false);
  const windowsMain = isWindows && windowLabel === "main" && isTauri();
  const canReveal = appLock.status !== null || appLock.readFailed;
  const revealed = useRef(document.documentElement.dataset.startupShown === "true");
  useEffect(() => {
    if (!windowsMain || revealed.current) return;
    const reveal = () => {
      revealed.current = true;
      void emit("main-window-ready").catch(() => { /* Native timeout handles lost IPC. */ });
    };
    if (canReveal) return afterFirstFrame(reveal);
    // Include time spent loading the entry. Fast launches skip the progress screen.
    const timer = window.setTimeout(reveal, Math.max(0, 350 - performance.now()));
    return () => window.clearTimeout(timer);
  }, [windowsMain, canReveal]);
  useEffect(()=>{
    const id=databaseHandoffId;
    if(!id)return;
    setDatabaseVisited(true);setActiveActivity("database");
    if(!databaseWorkspaceReady||appLock.status?.locked!==false||databaseHandoffStarted.current===id)return;
    databaseHandoffStarted.current=id;
    const workspace=databaseWorkspace.current!;
    void import("../database/handoffTarget").then(({acceptDatabaseHandoff})=>acceptDatabaseHandoff(id,databaseApi,snapshot=>workspace.stageHandoff(snapshot))).then(session=>{
      workspace.completeHandoff(session);
      setDatabaseHandoffId(null);setDatabaseHandoffError("");
    }).catch(error=>{
      setDatabaseHandoffId(null);
      setDatabaseHandoffError(error instanceof Error?error.message:"数据库标签移窗失败，原窗口保留会话。");
    });
  },[databaseHandoffId,databaseWorkspaceReady,appLock.status?.locked]);


  const rdp = useRdp(appLock.status?.locked ?? true);
  const reloadSmb = useCallback(async () => { if (!appLock.status?.locked) setSmbProfiles(await listSmbProfiles()); }, [appLock.status?.locked]);
  useEffect(() => {
    if (appLock.status?.locked) { setSmbProfiles([]); setSmbEditor(null); setSmbDeleteTarget(null); return; }
    void reloadSmb().catch((error: Error) => toast(error.message, "error"));
  }, [appLock.status?.locked, reloadSmb]);
  useEffect(() => {
    if (appLock.status?.locked) {
      setRdpConnectTarget(null); setRdpEditor(null); setRdpDeleteTarget(null);
    }
  }, [appLock.status?.locked]);
  const {
    commandCompletion,
    setCommandCompletion,
    commandNotifications,
    setCommandNotifications,
    commandHistoryLimit,
    setCommandHistoryLimit,
    copyOnSelect,
    fontFamily,
    fontSize,
    lineHeight,
    letterSpacing,
    setLineHeight,
    stepLineHeight,
    resetLineHeight,
    setLetterSpacing,
    resetLetterSpacing,
    gpuAcceleration,
    resetFontSize,
    rightClick,
    setCopyOnSelect,
    setFontFamily,
    setFontSize,
    setGpuAcceleration,
    terminalBgImage,
    terminalBackgroundError,
    setTerminalBgImage,
    terminalBgOpacity,
    setTerminalBgOpacity,
    terminalBgGlassEnabled,
    setTerminalBgGlassEnabled,
    terminalBgGlassBlur,
    setTerminalBgGlassBlur,
    terminalWorkspaceRightInset,
    setTerminalWorkspaceRightInset,
    terminalWorkspaceBottomInset,
    setTerminalWorkspaceBottomInset,
    s3DownloadConcurrency,
    s3UploadConcurrency,
    setS3DownloadConcurrency,
    setS3UploadConcurrency,
    setRightClick,
  } = useTerminalSettings();
  const editorSettings = useEditorSettings(fontFamily, fontSize);
  const {
    allTags,
    createProfile,
    deleteProfile,
    errorMessage,
    isLoading,
    profiles,
    reloadProfiles,
    setSelectedProfileId,
    toggleFavorite,
    updateProfile,
    renameTag,
  } = useProfiles();
  const s3Profiles = useS3Profiles();
  const jumpservers = useJumpServerProfiles(appLock.status?.locked ?? true);
  const [jumpServerOpen, setJumpServerOpen] = useState<string | null>(null);
  const [jumpServerEditor, setJumpServerEditor] = useState<{ profile: JumpServerProfile | null; initialFolder?: string; clone?: boolean } | null>(null);
  const [jumpServerDelete, setJumpServerDelete] = useState<JumpServerProfile | null>(null);
  const commandCompletionNoticesRef = useRef<CommandCompletionNoticeHandle>(null);
  const {
    activeSessionId,
    isSessionsLoaded,
    cancelReconnect,
    commandActivity,
    targetAddresses,
    sftpTargets,
    closeSession,
    forgetSession,
    getBacklog,
    reconnectSession,
    handleTerminalKey,
    resizeSession,
    sessions: allSessions,
    terminalTransfers,
    terminalConflicts,
    cancelTerminalTransfer,
    resolveTerminalConflict,
    setActiveSessionId,
    startLocalSession,
    startSession,
    attachSession,
    subscribeOutput,
    writeToSession,
  } = useTerminalSessions(initialWorkspace ? initialState.sessionIds : undefined, handleCommandCompleted, initialState.runningSessionIds);
  const { confirmClose, closeDialog, cancelClose: cancelTerminalClose } = useTerminalCloseGuard(commandActivity);
  const bulkClosingRef = useRef(false);
  const windowCloseRef = useRef<() => Promise<boolean>>(async () => false);
  const {
    editorTabs, getEditorTabs, replaceEditorTab, activeEditorId, focusEditorTab, openEditorEntry, addEditorTab, closeEditorTab, renameEditorTab,
    sftpTabs,
    activeBrowserId,
    focusBrowserTab,
    activeSftpId,
    openSftpTab,
    duplicateSftpTab,
    closeSftpTab,
    closeSftpTabsForProfile,
    updateSftpTabPaths,
    renameSftpTab,
    focusSftpTab,
    focusTerminal,
    tabOrder,
    syncTabOrder,
    reorderTab,
  } = useWorkspace(initialState.sftpTabs, initialState.tabOrder);
  const editorHandles = useRef(new Map<string, EditorWorkbenchHandle>());
  const editorLocked = useRef(true); editorLocked.current = appLock.status?.locked !== false;
  const isEditorActive = activeEditorId !== null;
  const [editorTitlebarHost, setEditorTitlebarHost] = useState<HTMLDivElement | null>(null);
  const editorRestoreSeed = useRef(initialState.editorWorkspaces ?? (windowLabel === "main" ? readEditorWorkspaceReferences(localStorage) : []));
  const editorRestored = useRef(false);
  const [editorHandoffPending, setEditorHandoffPending] = useState(Boolean(initialState.editorHandoffId));
  const handoffAcknowledged = useRef(false);
  const detachingEditors = useRef(new Set<string>());
  async function acknowledgeEditorHandoff(id: string | undefined, ready: boolean) {
    const handoffId = initialState.editorHandoffId;
    if (!handoffId || handoffAcknowledged.current) return;
    handoffAcknowledged.current = true;
    let released = false;
    try { await editorHandoffReady(handoffId, ready); released = await waitEditorHandoff(handoffId, true); }
    catch { /* The source may have closed or cancelled while this window loaded. */ }
    if (!released || !ready) {
      const tab = id ? editorTabsRef.current.find((item) => item.id === id) : undefined;
      if (tab) { await closeEditorWorkspace(tab.workspace.id).catch(() => undefined); editorReferences.current.delete(tab.id); persistEditorReferences(); closeEditorTab(tab.id); }
      toast("移窗未完成，源工作区已保留。", "info");
    }
    setEditorHandoffPending(false);
  }
  const editorTabsRef = useRef(editorTabs); editorTabsRef.current = editorTabs;
  const [editorReferenceRevision, setEditorReferenceRevision] = useState(0);
  const editorStorageWarning = useRef(false);
  function reportEditorStorageFailure() { if (!editorStorageWarning.current) { editorStorageWarning.current = true; toast("编辑布局未能保存到本机，请检查存储空间。文件正文保存不受影响。", "info"); } }
  const editorReferences = useRef(new Map<string, EditorWorkspaceReference>());
  const pendingEditorReferences = useRef(new Set(editorRestoreSeed.current));
  function persistEditorReferences() {
    if (windowLabel !== "main") return;
    try { localStorage.setItem(EDITOR_WORKSPACES_KEY, JSON.stringify([...pendingEditorReferences.current, ...editorReferences.current.values()].slice(0, 16))); }
    catch { reportEditorStorageFailure(); }
  }
  function rememberEditorState(id: string, workspaceId: string, state: EditorLayoutReference) {
    const tab = getEditorTabs().find((item) => item.id === id && item.workspace.id === workspaceId); if (!tab) return;
    const reference = { source: tab.workspace.source, rootPath: tab.workspace.rootPath, initialFile: tab.workspace.rootPath ? null : initialEditorFile(state), title: tab.title, state };
    if (JSON.stringify(editorReferences.current.get(id)) === JSON.stringify(reference)) return;
    editorReferences.current.set(id, reference);
    try { storeEditorFolderLayout(localStorage, reference); } catch { reportEditorStorageFailure(); }
    setEditorReferenceRevision((n) => n + 1);
    persistEditorReferences();
  }
  async function openTextEditor(source: FileSource = { kind: "local" }, path?: string, directory?: boolean, reference?: EditorWorkspaceReference, forceNew = false, contextRoot?: string, preferredEmptyId?: string) {
    if (appLock.status?.locked !== false || closingWindowRef.current) return;
    let unadoptedWorkspaceId: string | null = null;
    try {
      if (path && !directory && !forceNew && !reference) {
        const existing = getEditorTabs().find((tab) => canReuseEditorWorkspace(tab.workspace, source, path, contextRoot));
        if (existing) { const handle = editorHandles.current.get(existing.id); if (handle) await handle.open(path); focusEditorTab(existing.id); setActiveActivity("sessions"); setFileTreeSessionId(null); return existing.id; }
      }
      const workspace = await openEditorWorkspace({ source, path, directory, rootPath: directory ? undefined : contextRoot });
      unadoptedWorkspaceId = workspace.id;
      if (editorLocked.current || closingWindowRef.current) { await closeEditorWorkspace(workspace.id); unadoptedWorkspaceId = null; return; }
      if (directory && workspace.rootPath && !reference && !forceNew) {
        const existing = getEditorTabs().find((tab) => tab.workspace.rootPath === workspace.rootPath && tab.workspace.source.kind === source.kind && (source.kind === "local" || (tab.workspace.source.kind === "sftp" && tab.workspace.source.profileId === source.profileId)));
        if (existing) { await closeEditorWorkspace(workspace.id); unadoptedWorkspaceId = null; focusEditorTab(existing.id); setActiveActivity("sessions"); setFileTreeSessionId(null); return existing.id; }
      }
      const folderRestore = !reference && !forceNew && workspace.rootPath ? readEditorFolderLayout(localStorage, source, workspace.rootPath) : null;
      if (directory && !reference && !forceNew && !editorHandoffPending) {
        const reused = reuseEmptyEditorWorkspace({ tabs: getEditorTabs().filter((tab) => !detachingEditors.current.has(tab.id)), preferredId: preferredEmptyId ?? activeEditorId,
          handles: editorHandles.current, workspace, restore: folderRestore?.state, replace: replaceEditorTab,
          titleFor: (tab) => {
            const defaultTitle = tab.workspace.source.kind === "local" ? "文本编辑器" : profiles.find((profile) => tab.workspace.source.kind === "sftp" && profile.id === tab.workspace.source.profileId)?.name ?? "远程编辑器";
            return tab.title === defaultTitle ? editorBaseName(source, workspace.rootPath!) : tab.title;
          },
        });
        if (reused) {
          unadoptedWorkspaceId = null;
          editorReferences.current.delete(reused.id); setEditorReferenceRevision((n) => n + 1); persistEditorReferences();
          focusEditorTab(reused.id); setActiveActivity("sessions"); setFileTreeSessionId(null);
          await closeEditorWorkspace(reused.previousWorkspaceId).catch(() => toast("目录已打开，但旧空工作区释放失败。", "info"));
          return reused.id;
        }
      }
      const id = addEditorTab(workspace, reference?.title ?? (path ? editorBaseName(source, path) : null) ?? (source.kind === "local" ? "文本编辑器" : profiles.find((p) => p.id === source.profileId)?.name ?? "远程编辑器"), reference?.state ?? folderRestore?.state);
      unadoptedWorkspaceId = null; setActiveActivity("sessions"); setFileTreeSessionId(null); return id;
    } catch (error) {
      if (unadoptedWorkspaceId) await closeEditorWorkspace(unadoptedWorkspaceId).catch(() => toast("临时编辑工作区清理失败，请关闭窗口后重试。", "info"));
      toast(error instanceof Error ? error.message : "打开编辑器失败。", "error");
    }
  }
  useEffect(() => {
    if (editorRestored.current || appLock.status?.locked !== false) return;
    editorRestored.current = true;
    void (async () => {
      for (const reference of editorRestoreSeed.current) {
        const request = editorRestoreRequest(reference);
        const id = await openTextEditor(request.source, request.path, request.directory, reference);
        if (id) pendingEditorReferences.current.delete(reference);
        else if (initialState.editorHandoffId) void acknowledgeEditorHandoff(undefined, false);
      }
    })();
  }, [appLock.status?.locked]);
  async function chooseTextEditor(directory: boolean, preferredEmptyId?: string) {
    try { await chooseLocalEditorPath(directory, (path, directory) => openTextEditor({ kind: "local" }, path, directory, undefined, false, undefined, preferredEmptyId)); }
    catch (error) { toast(error instanceof Error ? error.message : "无法选择文件。", "error"); }
  }
  async function handleOpenEditorEntry() {
    if (editorLocked.current || closingWindowRef.current || editorHandoffPending) return;
    const id = await openEditorEntry(() => openTextEditor());
    if (id && !editorLocked.current && !closingWindowRef.current) {
      setActiveActivity("sessions"); setFileTreeSessionId(null);
    }
  }
  const switchingEditorRoots = useRef(new Set<string>());
  async function setEditorRoot(id: string, path: string) {
    const tab = getEditorTabs().find((item) => item.id === id);
    const handle = editorHandles.current.get(id);
    if (!tab || !handle || path === tab.workspace.rootPath || switchingEditorRoots.current.has(id)) return;
    const allowed = () => !editorLocked.current && !closingWindowRef.current && !editorHandoffPending
      && !detachingEditors.current.has(id) && editorHandles.current.get(id) === handle
      && getEditorTabs().some((item) => item.id === id && item.workspace.id === tab.workspace.id);
    switchingEditorRoots.current.add(id);
    try {
      const changed = await switchWorkspaceRoot({ handle, allowed,
        open: () => openEditorWorkspace({ source: tab.workspace.source, path, directory: true }),
        replace: (workspace) => replaceEditorTab(id, tab.workspace.id, workspace, editorBaseName(workspace.source, workspace.rootPath ?? path)),
        release: closeEditorWorkspace,
      });
      if (!changed) return;
      editorReferences.current.delete(id); setEditorReferenceRevision((n) => n + 1); persistEditorReferences();
      focusEditorTab(id); setActiveActivity("sessions"); setFileTreeSessionId(null);
      await closeEditorWorkspace(tab.workspace.id).catch(() => toast("根目录已更新，但旧工作区释放失败。", "info"));
    } catch (error) { toast(error instanceof Error ? error.message : "设置根目录失败。", "error"); }
    finally { switchingEditorRoots.current.delete(id); }
  }
  async function closeTextEditor(id: string) {
    const tab = editorTabs.find((item) => item.id === id); if (!tab) return;
    const handle = editorHandles.current.get(id);
    // A loading editor cannot contain edits; mounted editors must agree before release.
    const plan = handle ? await handle.prepareClose() : null;
    if (handle && (!plan || !handle.validClose(plan))) return;
    handle?.freeze();
    try { await closeEditorWorkspace(tab.workspace.id); editorReferences.current.delete(id); persistEditorReferences(); closeEditorTab(id); }
    catch (error) { handle?.thaw(); toast(error instanceof Error ? error.message : "关闭编辑器失败。", "error"); }
  }
  const browserTabs = useBrowserTabs((id) => {
    focusBrowserTab(id);
    setFileTreeSessionId(null);
    setActiveActivity("sessions");
  }, Boolean(initialWorkspace && !initialState.sessionIds.length && !initialState.sftpTabs.length));
  // Keep the browser surface selected until focus reconciliation completes;
  // rendering a terminal during the removal event would steal keyboard focus.
  const isBrowserActive = activeBrowserId !== null;
  const { recentIds, recordUse, displayLimit: recentConnectionsLimit, setDisplayLimit: setRecentConnectionsLimit } = useRecentConnections();
  async function connectRdp(profile: RdpProfile, password?: string) {
    if (!rdp.engine?.available) throw new Error(rdp.engine?.message ?? "RDP 引擎正在检查，请稍后重试。");
    await startRdpSession(profile.id, password); recordUse(profile.id); await rdp.reload();
  }
  function openRdp(profile: RdpProfile) {
    if (!rdp.engine?.available) { toast(rdp.engine?.message ?? "RDP 引擎正在检查。", "error"); return; }
    if (!profile.hasPassword) { setRdpConnectTarget(profile); return; }
    void connectRdp(profile).catch((e: Error) => toast(e.message, "error"));
  }
  function connectManagedProfile(profile: ConnectionProfile) {
    if (isJumpServerProfile(profile)) { setJumpServerOpen(profile.id); recordUse(profile.id); setActiveActivity("connections"); }
    else if (isRdpProfile(profile)) openRdp(profile);
    else if (isSmbProfile(profile)) void mapSmbProfile(profile.id).then(() => { recordUse(profile.id); toast(isMacOS ? "已将连接请求交给 Finder。" : `${profile.driveLetter}: 已映射`, "success"); }).catch((e: Error) => toast(e.message, "error"));
    else if (profile.connectionType === "sftp") handleOpenSftpForProfile(profile); else handleConnectProfile(profile);
  }
  function editManagedProfile(profile: ConnectionProfile) {
    if (isJumpServerProfile(profile)) setJumpServerEditor({ profile });
    else if (isRdpProfile(profile)) setRdpEditor({ profile });
    else if (isSmbProfile(profile)) setSmbEditor({ profile });
    else openEditProfile(profile);
  }

  function reconnectRdp(profileId: string) {
    const profile = rdp.profiles.find((p) => p.id === profileId);
    if (profile) openRdp(profile); else toast("RDP 配置已删除，请重新创建。", "error");
  }
  function rdpAction(action: Promise<unknown>) {
    void action.catch((e: Error) => toast(e.message, "error"));
  }
  const panes = usePaneLayout();
  const { workspaces: detachedWorkspaces, addWorkspace } = useDetachedWorkspaces();
  // A compact remote tree can be docked alongside one SSH terminal. It is a
  // workspace presentation state, not a separate tab or an additional shell.
  const [fileTreeSessionId, setFileTreeSessionId] = useState<string | null>(null);
  const { collapsed: sidebarCollapsed, setCollapsed: setSidebarCollapsed, toggle: toggleSidebar, context: sidebarContext } =
    useSidebarDetails(activeActivity, isEditorActive, isBrowserActive, Boolean(fileTreeSessionId && fileTreeSessionId === activeSessionId));
  const pendingSftpTerminalStarts = useRef(new Set<string>());
  const [openRemoteFilePaths, setOpenRemoteFilePaths] = useState<string[]>([]);
  const [activeRemoteFilePath, setActiveRemoteFilePath] = useState<string | null>(null);
  const [terminalNames, setTerminalNames] = useState<Record<string, string>>(initialState.terminalNames);
  const [paneNames, setPaneNames] = useState<Record<string, string>>(initialState.paneNames);
  const closingExitedShellsRef = useRef(new Set<string>());
  const previousSessionIdsRef = useRef(new Set<string>());

  const detachedTerminalSessionIds = new Set(
    detachedWorkspaces.filter((workspace) => workspace.label !== windowLabel).flatMap(workspaceSessionIds),
  );
  const sessions = allSessions.filter((session) => !detachedTerminalSessionIds.has(session.id));
  const visibleSessions = sessions;
  const activeSession = sessions.find((session) => session.id === activeSessionId) ?? null;

  useEffect(() => {
    for (const layout of initialState.layouts) panes.replaceLayout(layout);
    for (const [id, snapshot] of Object.entries(initialState.terminalSnapshots)) restoreTerminalSnapshot(id, snapshot);
  }, [initialState, panes.replaceLayout]);

  const seededActiveRef = useRef(false);
  useEffect(() => {
    if (!isSessionsLoaded || seededActiveRef.current) return;
    seededActiveRef.current = true;
    if (initialWorkspace?.terminal) setActiveSessionId(initialWorkspace.terminal.layout?.focusedPaneId ?? initialState.sessionIds[0] ?? null);
  }, [isSessionsLoaded, initialWorkspace, initialState, setActiveSessionId]);

  const workbench: DetachedWorkbench = {
    sessionIds: sessions.map((session) => session.id),
    runningSessionIds: sessions.filter((session) => commandActivity.has(session.id)).map((session) => session.id),
    layouts: panes.layouts.filter((layout) => paneSessionIds(layout).some((id) => sessions.some((session) => session.id === id))),
    terminalNames, paneNames, terminalSnapshots: {}, sftpTabs, tabOrder, editorWorkspaces: [...editorReferences.current.values()].slice(0, 16), s3ProfileIds: s3TabProfileIds,
  };
  const workbenchRef = useRef(workbench);
  workbenchRef.current = workbench;
  const workbenchKey = JSON.stringify(workbench);
  void editorReferenceRevision;
  useEffect(() => {
    if (!initialWorkspace || !isSessionsLoaded || closingWindowRef.current) return;
    void updateDetachedWorkbench(JSON.parse(workbenchKey) as DetachedWorkbench).catch((error: Error) => toast(error.message, "error"));
  }, [initialWorkspace, isSessionsLoaded, workbenchKey]);

  useEffect(() => {
    if (activeSessionId && !sessions.some((session) => session.id === activeSessionId)) setActiveSessionId(sessions[0]?.id ?? null);
  }, [activeSessionId, sessions, setActiveSessionId]);

  useEffect(() => {
    const activeIds = new Set(sessions.map((session) => session.id));
    setTerminalNames((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([id]) => activeIds.has(id)));
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
    setPaneNames((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([id]) => activeIds.has(id)));
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
  }, [sessions]);

  function defaultTerminalName(session: TerminalSession) {
    if (session.kind === "ssh") {
      return defaultSshTerminalTitle(
        session,
        profiles.find((profile) => profile.id === session.profileId),
        targetAddresses[session.id],
      );
    }
    const terminalWindowId = panes.findLayout(session.id)?.tabSessionId ?? session.id;
    const siblings = sessions.filter((candidate) => {
      if (candidate.kind !== session.kind || candidate.profileId !== session.profileId) return false;
      const layout = panes.findLayout(candidate.id);
      return !layout || layout.tabSessionId === candidate.id;
    });
    return `本地终端 ${Math.max(0, siblings.findIndex((candidate) => candidate.id === terminalWindowId)) + 1}`;
  }

  function terminalName(session: TerminalSession) {
    return terminalNames[session.id] ?? defaultTerminalName(session);
  }

  function defaultPaneName(sessionId: string) {
    const layout = panes.findLayout(sessionId);
    const index = layout ? paneSessionIds(layout).indexOf(sessionId) : -1;
    return `Pane ${Math.max(0, index) + 1}`;
  }

  function paneName(sessionId: string) {
    return paneNames[sessionId] ?? defaultPaneName(sessionId);
  }

  function terminalTabTitle(session: TerminalSession) {
    if (!terminalNames[session.id]) return terminalName(session);
    const hostName = session.kind === "ssh"
      ? profiles.find((profile) => profile.id === session.profileId)?.name ?? session.title
      : "本地";
    return `${terminalName(session)}（${hostName}）`;
  }

  function handleRenameTerminal(sessionId: string, name: string) {
    setTerminalNames((current) => {
      if (name) {
        return { ...current, [sessionId]: name };
      }
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
  }

  function handleRenamePane(sessionId: string, name: string) {
    setPaneNames((current) => {
      if (name) return { ...current, [sessionId]: name };
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
  }

  // Keep the path in preferences, but only retain the image while it has a consumer.
  const [terminalBgDataUrl, setTerminalBgDataUrl] = useState<string | null>(null);
  const terminalWallpaperGlassSupported = supportsTerminalWallpaperGlass();
  const wallpaperPath = appLock.status?.locked === false
    && (isSettingsOpen || (sessions.length > 0 && terminalBgGlassEnabled && terminalWallpaperGlassSupported))
    ? terminalBgImage : "";
  const hasTerminalWallpaper = (
    Boolean(terminalBgDataUrl)
    && terminalBgGlassEnabled
    && terminalWallpaperGlassSupported
  );

  useEffect(() => {
    let cancelled = false;
    setTerminalBgDataUrl(null);
    if (!wallpaperPath) {
      return;
    }
    void readImageDataUrl(wallpaperPath)
      .then((url) => {
        if (!cancelled) setTerminalBgDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setTerminalBgDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [wallpaperPath]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(
      "--terminal-bg-image",
      terminalBgDataUrl ? `url("${terminalBgDataUrl}")` : "none",
    );
    // Below 100% the terminal surface is translucent so the wallpaper (or the
    // app background) shows through; at 100% it stays the flat terminal colour.
    root.style.setProperty(
      "--terminal-surface",
      terminalBgOpacity >= 100
        ? "var(--terminal-bg)"
        : `rgb(var(--terminal-bg-rgb) / ${terminalBgOpacity}%)`,
    );
    root.style.setProperty("--terminal-wallpaper-blur", `${terminalBgGlassBlur}px`);
  }, [terminalBgDataUrl, terminalBgGlassBlur, terminalBgOpacity]);

  const isS3 = activeActivity === "s3";
  const isArtifactory = activeActivity === "artifactory";
  const isDatabase = activeActivity === "database";
  const isConnections = activeActivity === "connections";
  const isApi = activeActivity === "api";
  const isTools = activeActivity === "tools";
  const isSftpActive = activeSftpId != null && sftpTabs.some((tab) => tab.id === activeSftpId);
  const activeSftpTab = sftpTabs.find((tab) => tab.id === activeSftpId) ?? null;
  const openSshProfileIds = new Set(sessions.filter(isOpenSshTerminal).map((session) => session.profileId));
  // Keep every attached SFTP tab mounted. Besides retaining its directory
  // state, this keeps an in-flight Tauri command and its progress listener
  // alive while the user temporarily switches to a terminal or another tab.
  const sftpTabSurfaces = sftpTabs
    .map((tab) => {
      const isActive = isSftpActive && tab.id === activeSftpId && !isConnections && !isS3 && !isArtifactory && !isDatabase && !isTools && !isApi && !appLock.status?.locked;
      const terminal = tab.asset ? undefined : findSftpTerminal(sessions, tab.profileId, activeSessionId);
      const profile = profiles.find((item) => item.id === tab.profileId);
      const directAsset = profile && jumpServerSftpTarget(profile.username);
      const sftpProfileId = tab.asset
        ? profile && (directAsset
          ? directAsset.address === tab.asset.address && directAsset.account === tab.asset.account ? profile.id : null
          : `koko-sftp:${profile.id}:${tab.asset.account}@${tab.asset.address}`)
        : tab.profileId;
      const host = profile?.host.trim();
      const endpoint = profile && host
        ? `${profile.username ? `${profile.username}@` : ""}${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${profile.port}`
        : undefined;
      return (
        <div aria-hidden={!isActive} className="sftp-tab" hidden={!isActive} key={tab.id}>
          <FileBrowser
            active={isActive}
            editorOptions={editorSettings.options}
            initialLocalPath={tab.localPath}
            initialRemotePath={tab.remotePath}
            onTabPathsChange={updateSftpTabPaths}
            onOpenEditor={(source, path, directory, rootPath) => { if (source === "local") void openTextEditor({ kind: "local" }, path, directory, undefined, false, rootPath); else if (sftpProfileId) void openTextEditor({ kind: "sftp", profileId: sftpProfileId }, path, directory, undefined, false, rootPath); }}
            onOpenSshTerminal={!tab.asset && profile && !openSshProfileIds.has(tab.profileId)
              ? () => void handleOpenSftpTerminal(profile)
              : undefined}
            profileId={sftpProfileId ?? null}
            singleRemote={Boolean(tab.asset)}
            remoteName={tab.asset?.address || profile?.name.trim() || tab.title}
            remoteEndpoint={tab.asset ? `${tab.asset.account} · 经 ${profile?.name ?? "JumpServer"}` : endpoint}
            tabId={tab.id}
            onOpenInTerminal={terminal && !sftpTargets[terminal.id] && targetAddresses[terminal.id] !== null ? (dir) => {
              const quoted = `'${dir.replace(/'/g, "'\\''")}'`;
              handleFocusTerminal(terminal.id);
              void writeToSession(terminal.id, `cd ${quoted}\r`);
            } : undefined}
          />
        </div>
      );
    });

  // Bring the active terminal surface to the front: clear any SFTP selection and
  // switch to the Sessions activity (S3 / Connections otherwise fill the column).
  const showTerminalSurface = useCallback(() => {
    focusTerminal();
    setActiveActivity(current => current === "sftp" ? current : "sessions");
  }, [focusTerminal]);

  const activeSessionProfile =
    activeSession && activeSession.kind === "ssh"
      ? (profiles.find((profile) => profile.id === activeSession.profileId) ?? null)
      : null;
  const activeCanSplit = panes.canSplit(activeSessionId);


  useEffect(() => {
    aiChat.setAppActionHandler((event, run) => {
      const complete = (result: string, isError = false) =>
        aiChat.completeAppAction(event.runId, event.callId, result, isError);
      const targetsCurrentTerminal = [
        "open_host_tools", "open_file_explorer", "open_port_forward",
        "split_horizontal", "split_vertical", "reconnect_active_session", "cancel_reconnect",
      ].includes(event.action);
      if (targetsCurrentTerminal && run.currentServer?.sessionId !== activeSession?.id) {
        complete("原终端已失去焦点。请回到原终端后在此会话中重试。", true);
        return;
      }
      const requireActiveSsh = () => {
        if (activeSession?.kind !== "ssh" || !activeSessionProfile) {
          complete("当前没有可用于此操作的 SSH 终端。请先连接服务器并聚焦对应终端。", true);
          return null;
        }
        return { profile: activeSessionProfile, session: activeSession };
      };

      switch (event.action) {
        case "show_sessions":
          focusTerminal();
          setActiveActivity("sessions");

          complete("已打开活动会话。");
          return;
        case "show_connections":
          setActiveActivity("connections");
          complete("已打开连接管理。");
          return;
        case "show_s3":
          setActiveActivity("s3");

          complete("已打开 S3 对象浏览器。");
          return;
        case "show_terminal":
          setActiveRemoteFilePath(null);
          showTerminalSurface();
          complete("已显示终端。");
          return;
        case "open_settings": {
          const category = isAiSettingsCategory(event.args.category) ? event.args.category : "appearance";
          openSettings(category);
          complete(`已打开“${category}”设置。`);
          return;
        }
        case "open_ai_config":
          setRightPanel("assistant");
          setIsAiConfigOpen(true);
          complete("已打开 AI 配置。");
          return;
        case "set_theme": {
          const theme = event.args.theme;
          if (!isAiThemeMode(theme)) {
            complete("主题参数无效。", true);
            return;
          }
          setThemeMode(theme);
          complete(`已切换为${theme === "system" ? "跟随系统" : theme === "light" ? "浅色" : "深色"}主题。`);
          return;
        }
        case "open_host_tools": {
          if (!requireActiveSsh()) return;
          setRightPanel("hosttools");
          complete("已打开主机工具。");
          return;
        }
        case "open_file_explorer": {
          const target = requireActiveSsh();
          if (!target) return;
          void openTextEditor({ kind: "sftp", profileId: target.profile.id }, undefined, true).then((id) => complete(id ? `已在编辑工作台打开 ${target.profile.name} 的文件列表。` : "文件列表未能打开。", !id));
          return;
        }
        case "open_port_forward": {
          const target = requireActiveSsh();
          if (!target) return;
          setForwardTarget({ profile: target.profile, sessionId: target.session.id });
          complete("已打开端口转发配置。");
          return;
        }
        case "open_sftp": {
          const profileId = aiStringArg(event.args, "server_id");
          const profile = profileId ? profiles.find((item) => item.id === profileId) : null;
          if (!profile) {
            complete("无法打开 SFTP：目标 SSH 配置不存在。", true);
            return;
          }
          setActiveActivity("sessions");
          handleOpenSftpForProfile(profile);
          complete(`已打开 ${profile.name} 的 SFTP。`);
          return;
        }
        case "new_local_terminal":
          void startLocalSession()
            .then(() => {
              showTerminalSurface();
              complete("已新建本地终端。");
            })
            .catch((error) => complete(
              `新建本地终端失败：${error instanceof Error ? error.message : "未知错误。"}`,
              true,
            ));
          return;
        case "new_ssh_profile":
          setActiveActivity("connections");
          openCreateProfile();
          complete("已打开新建 SSH 连接页面。");
          return;
        case "new_s3_profile":
          setActiveActivity("s3");

          setS3EditorState({ mode: "create", profile: null });
          complete("已打开新建 S3 配置页面。");
          return;
        case "split_horizontal":
        case "split_vertical": {
          if (!activeSession) {
            complete("当前没有可分屏的终端。", true);
            return;
          }
          if (!activeCanSplit) {
            complete("当前终端已达到分屏数量上限。", true);
            return;
          }
          void handleSplit(event.action === "split_horizontal" ? "h" : "v");
          complete(`已请求${event.action === "split_horizontal" ? "左右" : "上下"}分屏。`);
          return;
        }
        case "reconnect_active_session":
          if (!activeSession) {
            complete("当前没有可重连的终端。", true);
            return;
          }
          handleReconnectActiveSession();
          complete("已请求重连当前终端。");
          return;
        case "cancel_reconnect":
          if (!activeSession || activeSession.status !== "reconnecting") {
            complete("当前终端不处于重连中。", true);
            return;
          }
          cancelReconnect(activeSession.id);
          complete("已取消当前终端的重连。");
          return;
        default:
          complete(`不支持的应用操作：${event.action}。`, true);
      }
    });
    return () => aiChat.setAppActionHandler(null);
  }, [
    aiChat.completeAppAction,
    aiChat.setAppActionHandler,
    activeSession,
    activeSessionProfile,
    activeCanSplit,
    cancelReconnect,
    handleOpenSftpForProfile,
    openCreateProfile,
    openSettings,
    profiles,
    startSession,
    startLocalSession,
    showTerminalSurface,
    recordUse,
    setThemeMode,
  ]);

  // Only prune after a session actually leaves. Splitting starts a session and
  // then adds its pane; pruning on that addition can race the layout update
  // and discard the brand-new first split before it appears.
  useEffect(() => {
    const liveSessionIds = new Set(sessions.map((session) => session.id));
    const removedSessionIds = new Set(
      [...previousSessionIdsRef.current].filter((id) => !liveSessionIds.has(id)),
    );
    previousSessionIdsRef.current = liveSessionIds;
    for (const id of removedSessionIds) closingExitedShellsRef.current.delete(id);
    setFileTreeSessionId((current) =>
      current && liveSessionIds.has(current) ? current : null,
    );
    if (removedSessionIds.size > 0) panes.pruneSessions(removedSessionIds);
  }, [panes.pruneSessions, sessions]);

  useEffect(() => {
    setTerminalFullscreenPaneId((current) =>
      current && sessions.some((session) => session.id === current) ? current : null,
    );
  }, [sessions]);

  useEffect(() => {
    setOpenRemoteFilePaths([]);
    setActiveRemoteFilePath(null);
  }, [fileTreeSessionId]);

  // Host-key trust (TOFU): queue first-use prompts; warn loudly on a changed key.
  useEffect(() => {
    const promptPromise = onHostKeyPrompt(async (event) => {
      if (!await isPromptWindow()) return;
      setHostKeyPrompts((current) =>
        current.some((item) => item.promptId === event.promptId) ? current : [...current, event],
      );
    });
    const changedPromise = onHostKeyChanged(async (event) => {
      if (!await isPromptWindow()) return;
      setHostKeyChanges((current) => current.some((item) =>
        item.host === event.host && item.port === event.port && item.storedFingerprint === event.storedFingerprint && item.presentedFingerprint === event.presentedFingerprint,
      ) ? current : [...current, event]);
    });
    return () => {
      void promptPromise.then((unlisten) => unlisten());
      void changedPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Surface transport-level recovery once per profile without spamming a toast
  // for every backoff attempt. Individual terminal panes continue to show their
  // own detailed reconnect status.
  useEffect(() => {
    const statusPromise = onSshTransportStatus((event) => {
      if (event.state === "connecting") {
        cancelledAuthProfiles.current.delete(event.profileId);
      }
      if (event.state === "reconnecting") {
        if (!reconnectingProfiles.current.has(event.profileId)) {
          reconnectingProfiles.current.add(event.profileId);
          toast(event.message ?? "共享 SSH 连接已断开，正在恢复…", "warning");
        }
        return;
      }
      if (event.state === "ready" && reconnectingProfiles.current.delete(event.profileId)) {
        toast("共享 SSH 连接已恢复。", "success");
        return;
      }
      if (event.state === "failed" && reconnectingProfiles.current.delete(event.profileId)) {
        toast(event.message ?? "共享 SSH 连接恢复失败，请重试操作。", "error");
      }
    });
    return () => {
      void statusPromise.then((unlisten) => unlisten());
    };
  }, []);

  function resolveHostKeyPrompt(promptId: string, accept: boolean) {
    void respondHostKeyPrompt(promptId, accept);
    setHostKeyPrompts((current) => current.filter((item) => item.promptId !== promptId));
  }

  async function resolveSshAuthPrompt(promptId: string, responses: string[] | null) {
    const prompt = sshAuthPrompts.find((item) => item.promptId === promptId);
    if (!prompt) return;
    if (responses === null) {
      cancelledAuthProfiles.current.add(prompt.profileId);
      setSshAuthPrompts((current) =>
        current.filter((item) => item.profileId !== prompt.profileId),
      );
    }
    await respondSshAuthPrompt(promptId, responses);
    if (responses !== null) {
      setSshAuthPrompts((current) => current.filter((item) => item.promptId !== promptId));
    }
  }

  function openCreateProfile() {
    setEditorState({ mode: "create", profile: null });
  }

  function openEditProfile(profile: SshProfile) {
    setEditorState({ mode: "edit", profile });
  }

  function closeEditor() {
    setEditorState(null);
  }

  function handleDeleteProfile(profileId: string) {
    const profile = profiles.find((item) => item.id === profileId);
    if (!profile) {
      return;
    }

    setSshProfileDeleteTarget(profile);
  }

  async function confirmDeleteSshProfile(profileId: string) {
    try {
      if (sftpTabs.some(tab => tab.profileId === profileId)) throw new Error("请先关闭该连接的 SFTP 标签，再删除配置，避免中断文件操作。");
      if (editorTabs.some((tab) => tab.workspace.source.kind === "sftp" && (tab.workspace.source.profileId === profileId || tab.workspace.source.profileId.startsWith(`koko-sftp:${profileId}:`)))) throw new Error("请先关闭该连接的编辑器工作台，再删除配置，避免丢失未保存内容。");
      await deleteProfile(profileId);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "删除 SSH 配置失败。");
    }
  }

  async function handleSubmitProfile(draft: ProfileDraft) {
    if (editorState?.mode === "edit" && editorState.profile) {
      await updateProfile(editorState.profile.id, draft);
    } else {
      await createProfile(draft, editorState?.profile?.id);
    }

    closeEditor();
  }

  async function handleToggleFavorite(profileId: string) {
    try {
      await toggleFavorite(profileId);
    } catch (error) {
      toast(error instanceof Error ? error.message : "更新收藏状态失败。", "error");
    }
  }

  async function handleSubmitS3Profile(draft: S3ProfileDraft) {
    if (s3EditorState?.mode === "edit" && s3EditorState.profile) {
      await s3Profiles.updateProfile(s3EditorState.profile.id, draft);
    } else {
      await s3Profiles.createProfile(draft);
    }
    setS3EditorState(null);
  }

  async function confirmDeleteS3Profile(profile: S3Profile) {
    try {
      await s3Profiles.deleteProfile(profile.id);
      closeS3Tab(profile.id);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "删除 S3 配置失败。");
    }
  }

  function openS3Profile(profile: S3Profile) {
    s3Profiles.setSelectedProfileId(profile.id);
    setS3TabProfileIds((current) =>
      current.includes(profile.id) ? current : [...current, profile.id],
    );
    setActiveS3ProfileId(profile.id);
  }

  function closeS3Tab(profileId: string) {
    const index = s3TabProfileIds.indexOf(profileId);
    const next = s3TabProfileIds.filter((id) => id !== profileId);
    setS3TabProfileIds(next);
    if (activeS3ProfileId === profileId) {
      const nextActive = next[index] ?? next[index - 1] ?? null;
      setActiveS3ProfileId(nextActive);
      s3Profiles.setSelectedProfileId(nextActive);
    }
  }

  async function handleConnectProfile(profile: SshProfile, size?: TerminalSize) {
    setSelectedProfileId(profile.id);
    try {
      await startSession(profile, size, { waitForInitialResize: size === undefined });
      recordUse(profile.id);
      showTerminalSurface();
    } catch (error) {
      toast(error instanceof Error ? error.message : "启动 SSH 会话失败。", "error");
    }
  }

  async function handleStartLocalSession() {
    try {
      await startLocalSession();
      showTerminalSurface();
    } catch (error) {
      toast(error instanceof Error ? error.message : "启动本地终端失败。", "error");
    }
  }

  // --- Split panes ----------------------------------------------------------
  async function handleSplit(dir: SplitDir) {
    if (!activeSessionId) {
      return;
    }
    const currentId = activeSessionId;
    // The new pane mirrors the one it was split from: splitting an SSH pane
    // opens another session to the same host, so you get a second shell on the
    // server you're actually working on. Only a local pane spawns a local shell.
    const source = sessions.find((session) => session.id === currentId);
    const sourceProfile =
      source?.kind === "ssh"
        ? (profiles.find((profile) => profile.id === source.profileId) ?? null)
        : null;
    if (!source || (source.kind === "ssh" && !sourceProfile && !isJumpServerSource(source.profileId))) {
      toast("原终端的连接配置已不存在，无法创建分屏。", "error");
      return;
    }
    try {
      const session = source.kind === "ssh"
        ? await startSession(sourceProfile ?? { id: source.profileId }, undefined, { activate: false })
        : await startLocalSession({ activate: false });
      panes.split(dir, currentId, session.id);
      setActiveSessionId(session.id);
      setTerminalFullscreenPaneId(null);
      setFileTreeSessionId(null);
      setActiveRemoteFilePath(null);
      showTerminalSurface();
    } catch (error) {
      toast(error instanceof Error ? error.message : "拆分终端失败。", "error");
    }
  }

  function remoteCleanupTargets(ids: string[]) {
    return new Set(allSessions.filter((session) =>
      ids.includes(session.id) && session.kind === "ssh" && session.status === "connected"
      && !isJumpServerSource(session.profileId)
    ).map((session) => session.id));
  }

  async function closeTerminalSessions(sessionIds: string[], title: string) {
    const remote = remoteCleanupTargets(sessionIds);
    if (!await confirmClose(sessionIds, title, remote)) return false;
    try {
      await Promise.all(sessionIds.map((id) => closeSession(id, remote.has(id), true)));
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "关闭终端失败，请重试。", "error");
      return false;
    }
  }

  async function handleClosePane(sessionId: string, shellExited = false) {
    if (shellExited) {
      await closeSession(sessionId);
    } else if (!await closeTerminalSessions([sessionId], paneName(sessionId))) {
      return;
    }
    const remaining = paneSessionIds(panes.findLayout(sessionId)).filter((id) => id !== sessionId);
    if (fileTreeSessionId === sessionId) {
      setFileTreeSessionId(null);
    }
    if (terminalFullscreenPaneId === sessionId) {
      setTerminalFullscreenPaneId(null);
    }
    panes.removePane(sessionId);
    const next = remaining[0];
    if (next && (!shellExited || activeSessionId === sessionId)) {
      setActiveSessionId(next);
      panes.focusPane(next);
    }
  }

  useEffect(() => {
    for (const session of visibleSessions) {
      if (session.status !== "exited" || closingExitedShellsRef.current.has(session.id)) continue;
      closingExitedShellsRef.current.add(session.id);
      void handleClosePane(session.id, true).catch((error: unknown) => {
        toast(error instanceof Error ? error.message : "关闭已退出的终端失败。", "error");
      });
    }
  }, [visibleSessions]);

  async function handleCloseTerminalWindow(tabSessionId: string) {
    const layout = panes.findLayoutByTab(tabSessionId);
    const sessionIds = layout ? paneSessionIds(layout) : [tabSessionId];
    const session = sessions.find((item) => item.id === tabSessionId);
    if (!await closeTerminalSessions(sessionIds, session ? terminalName(session) : "终端窗口")) return;
    if (sessionIds.includes(fileTreeSessionId ?? "")) setFileTreeSessionId(null);
    if (!layout) {
      if (terminalFullscreenPaneId === tabSessionId) {
        setTerminalFullscreenPaneId(null);
      }
      return;
    }
    if (paneSessionIds(layout).includes(terminalFullscreenPaneId ?? "")) {
      setTerminalFullscreenPaneId(null);
    }
    panes.removeLayout(tabSessionId);
  }

  // --- Session-tree node actions -------------------------------------------
  function handleFocusTerminal(sessionId: string) {
    setFileTreeSessionId(null);
    panes.focusPane(sessionId);
    setActiveSessionId(sessionId);
    focusTerminal();
  }

  async function handleNewTerminalForNode(node: SessionNode) {
    if (node.kind === "ssh" && node.profile) {
      await handleConnectProfile(node.profile);
    } else if (node.kind === "ssh") {
      const source = node.sessions[0];
      if (source && isJumpServerSource(source.profileId)) {
        try { await startSession({ id: source.profileId }); showTerminalSurface(); }
        catch (error) { toast(error instanceof Error ? error.message : "无法新建资产终端。", "error"); }
      }
    } else {
      await handleStartLocalSession();
    }
  }

  function sftpAssetForActiveTerminal(profile: SshProfile) {
    const session = activeSession?.profileId === profile.id && activeSession.status === "connected"
      ? activeSession
      : undefined;
    return session ? sftpTargets[session.id] : undefined;
  }

  function openProfileSftp(profile: SshProfile, asset?: JumpServerSftpTarget) {
    setActiveActivity(current => current === "sftp" ? current : "sessions");
    openSftpTab(profile.id, asset ? asset.address : profile.name, asset);
    recordUse(profile.id);
  }

  function handleOpenSftpForProfile(profile: SshProfile) {
    openProfileSftp(profile, jumpServerSftpTarget(profile.username));
  }

  function handleOpenSftpFromTerminal(profile: SshProfile) {
    const asset = jumpServerSftpTarget(profile.username) ?? sftpAssetForActiveTerminal(profile);
    if (!asset && activeSession?.profileId === profile.id && targetAddresses[activeSession.id] === null) {
      toast("尚未识别到当前 JumpServer 资产。请先在终端进入目标机器，或从连接管理打开授权资产目录。", "error");
      return;
    }
    openProfileSftp(profile, asset);
  }

  async function handleOpenSftpTerminal(profile: SshProfile) {
    const existing = findSftpTerminal(sessions, profile.id, activeSessionId, { includePending: true });
    if (existing) { handleFocusTerminal(existing.id); setActiveRemoteFilePath(null); return; }
    const pending = pendingSftpTerminalStarts.current;
    if (pending.has(profile.id)) return;
    pending.add(profile.id);
    try {
      await handleConnectProfile(profile);
    } finally {
      pending.delete(profile.id);
    }
  }

  async function handleRenameConnectionFolder(oldPath: string, newName: string) {
    await renameConnectionFolder(oldPath, newName);
    await Promise.all([reloadProfiles(), rdp.reload(), jumpservers.reload(), reloadSmb()]);
  }
  async function handleRenameConnectionTag(oldTag: string, newTag: string) {
    await renameTag(oldTag, newTag);
    await Promise.all(rdp.profiles.filter(p => p.tags.includes(oldTag)).map(p => saveRdpProfile({ ...p, tags: [...new Set(p.tags.map(t => t === oldTag ? newTag : t))] }, { action: "keep" })));
    await Promise.all(smbProfiles.filter(p => p.tags.includes(oldTag)).map(p => saveSmbProfile({ ...p, tags: [...new Set(p.tags.map(t => t === oldTag ? newTag : t))] })));
    await Promise.all([rdp.reload(), reloadSmb()]);
  }

  function handleOpenForwardForNode(node: SessionNode) {
    const session = node.sessions[0];
    if (node.profile && session) {
      setForwardTarget({ sessionId: session.id, profile: node.profile });
    }
  }

  function handleOpenFileListForNode(node: SessionNode) {
    if (node.kind === "ssh" && !node.profile) {
      return;
    }
    void openTextEditor(node.kind === "local" ? { kind: "local" } : { kind: "sftp", profileId: node.profile!.id }, undefined, true);
  }

  function handleOpenRemoteFile(path: string, rootPath?: string) {
    if (!isEditorImage(path)) {
      if (isLocalFileTree) void openTextEditor({ kind: "local" }, path, false, undefined, false, rootPath);
      else if (fileTreeProfile) void openTextEditor({ kind: "sftp", profileId: fileTreeProfile.id }, path, false, undefined, false, rootPath);
      return;
    }
    setOpenRemoteFilePaths((current) => (current.includes(path) ? current : [...current, path]));
    setActiveRemoteFilePath(path);
  }

  function handleCloseRemoteFile(path: string) {
    setOpenRemoteFilePaths((current) => {
      const next = current.filter((item) => item !== path);
      setActiveRemoteFilePath((active) => {
        if (active !== path) {
          return active;
        }
        return next[next.length - 1] ?? null;
      });
      return next;
    });
  }

  function handleRenameRemoteFile(oldPath: string, newPath: string) {
    setOpenRemoteFilePaths((current) =>
      current.map((path) => (path === oldPath ? newPath : path)),
    );
    setActiveRemoteFilePath((current) => (current === oldPath ? newPath : current));
  }

  async function handleDisconnectNode(node: SessionNode) {
    if (!await closeTerminalSessions(node.sessions.map((session) => session.id), node.title)) return;
    if (node.sessions.some((session) => session.id === fileTreeSessionId)) {
      setFileTreeSessionId(null);
    }
    if (node.kind === "ssh" && node.profile) {
      closeSftpTabsForProfile(node.profile.id);
    }
  }

  function handleReconnectActiveSession() {
    if (activeSession) {
      void reconnectSession(activeSession.id);
    }
  }

  function handleOpenPortForward() {
    if (activeSession?.kind === "ssh" && activeSessionProfile) {
      setForwardTarget({ sessionId: activeSession.id, profile: activeSessionProfile });
    }
  }

  function openTools(id?: ToolId) {
    if (id) setToolId(id);
    setToolsVisited(true);
    setActiveActivity("tools");
    setZenMode(false);
    setTerminalFullscreenPaneId(null);
  }

  function handleSelectActivity(next: ActivityId) {
    if(next === "api") { setApiVisited(true); setSidebarCollapsed(false); }
    if (next === "database") {setDatabaseVisited(true);setSidebarCollapsed(false);}
    if (next === "sessions" || next === "sftp") focusTerminal();
    if (next === "tools") {
      openTools();
      return;
    }
    setActiveActivity(next);
  }

  const toggleRightPanel = useCallback((panel: RightPanelId) => {
    setRightPanel((current) => (current === panel ? null : panel));
  }, []);

  const activeSessionLabel = activeSession
    ? activeSessionProfile
      ? `${activeSessionProfile.username}@${activeSessionProfile.host}:${activeSessionProfile.port}`
      : activeSession.title
    : "";
  const canForward = activeSession?.kind === "ssh" && activeSessionProfile != null;

  // An active terminal is optional AI context. Without one, the assistant can
  // still inspect saved profiles and ask to open a new SSH connection.
  const aiCurrentServer = activeSession
    ? {
        id: activeSession.kind === "ssh" ? activeSession.profileId : "local",
        label: activeSessionLabel || activeSession.title,
        sessionId: activeSession.id,
        kind: activeSession.kind,
      }
    : null;

  function openSettings(category?: SettingsCategory) {
    setSettingsCategory(category);
    setIsSettingsOpen(true);
  }

  const dismissStartupUpdate = useCallback(() => {
    if (startupUpdate) {
      void startupUpdate.close().catch(() => {
        // The resource is released automatically when the window closes.
      });
    }
    setStartupUpdate(null);
  }, [startupUpdate]);

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented) {
      return;
    }
    const target = event.target;
    if (rightClick === "menu" && target instanceof Element && target.closest(".terminal-view")) {
      return;
    }
    if (target instanceof Element && target.closest(".tools-workspace textarea, .tools-workspace input")) return;
    event.preventDefault();
  }

  const sidebarWidth = isS3 ? s3PanelWidth : sessionsPanelWidth;
  const setSidebarWidth = isS3 ? setS3PanelWidth : setSessionsPanelWidth;
  const paneTabBySession = new Map<string, string>();
  for (const layout of panes.layouts) {
    for (const sessionId of paneSessionIds(layout)) {
      paneTabBySession.set(sessionId, layout.tabSessionId);
    }
  }
  const activePaneLayout = panes.findLayout(activeSessionId);

  const toggleTerminalFullscreen = useCallback(() => {
    const paneId = activePaneLayout?.focusedPaneId ?? activeSessionId;
    if (!paneId) {
      return;
    }
    setTerminalFullscreenPaneId((current) => current === paneId ? null : paneId);
    if (terminalFullscreenPaneId !== paneId) {
      // A focused terminal should never be hidden by its file editor. The tree
      // itself remains open, so restoring fullscreen returns to the same view.
      setActiveRemoteFilePath(null);
      focusTerminal();
      setActiveActivity("sessions");
      setZenMode(false);
    }
  }, [activePaneLayout, activeSessionId, focusTerminal, terminalFullscreenPaneId]);

  // Application-level shortcuts must be handled here so focused terminals do
  // not send their keypresses to the remote shell.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (isLockAppShortcut(event) && appLock.status?.settings.enabled && !appLock.status.locked) {
        event.preventDefault();
        void appLock.lock();
      } else if (isCommandPaletteShortcut(event)) {
        event.preventDefault();
        setIsPaletteOpen((open) => !open);
      } else if (!isTools && !isApi && isTerminalFullscreenShortcut(event)) {
        event.preventDefault();
        toggleTerminalFullscreen();
      } else if (isFocusModeExitShortcut(event) && terminalFullscreenPaneId) {
        event.preventDefault();
        setTerminalFullscreenPaneId(null);
      } else if (isFocusModeExitShortcut(event) && zenMode) {
        setZenMode(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [appLock.lock, appLock.status?.locked, appLock.status?.settings.enabled, terminalFullscreenPaneId, toggleTerminalFullscreen, zenMode]);

  // Every pane tree has one terminal-window tab. Child panes never appear as
  // independent tabs, even while another terminal window is active.
  const editorTabLabelMap = new Map(editorWorkspaceLabels(editorTabs).map((item) => [item.id, item]));
  const workspaceTabs: WorkspaceTabItem[] = [
    ...sessions
      .filter((session) => !detachedTerminalSessionIds.has(session.id))
      .filter((session) => {
        const tabSessionId = paneTabBySession.get(session.id);
        return !tabSessionId || tabSessionId === session.id;
      })
      .map((session) => ({
        id: session.id,
        kind: session.kind === "ssh" ? ("ssh" as const) : ("local" as const),
        icon: session.kind === "ssh"
          ? profileIconName(profiles.find((profile) => profile.id === session.profileId)?.icon)
          : ("terminalTool" as const),
        ...terminalTabConnection(session, profiles.find((profile) => profile.id === session.profileId)),
        title: terminalTabTitle(session),
        renameValue: terminalName(session),
        active: !isDatabase && !isEditorActive && !isBrowserActive && !isSftpActive && (session.id === activeSessionId || session.id === paneTabBySession.get(activeSessionId ?? "")),
        terminalConnected: (panes.findLayout(session.id)
          ? paneSessionIds(panes.findLayout(session.id))
          : [session.id]
        ).every((paneId) => sessions.find(item => item.id === paneId)?.status === "connected"),
        running: (panes.findLayout(session.id)
          ? paneSessionIds(panes.findLayout(session.id))
          : [session.id]
        ).some((paneId) => commandActivity.has(paneId)),
      })),
    ...editorTabs.map((tab) => { const label = editorTabLabelMap.get(tab.id)!; return { id: tab.id, kind: "editor" as const, icon: "editor" as const, title: label.title, sourceLabel: label.source, description: label.description, renameValue: tab.title, active: !isDatabase && tab.id === activeEditorId }; }),
    ...browserTabs.map((tab) => ({
      id: tab.id, kind: "browser" as const, icon: "globe" as const,
      title: tab.title || "浏览器", renameValue: tab.title || "浏览器",
      active: !isDatabase && isBrowserActive && tab.id === activeBrowserId,
    })),
    ...sftpTabs.map((tab) => ({
      id: tab.id,
      kind: "sftp" as const,
      icon: sftpConnectionIconName(profiles.find((profile) => profile.id === tab.profileId)?.icon),
      title: `SFTP · ${tab.title}`,
      renameValue: tab.title,
      active: !isDatabase && isSftpActive && tab.id === activeSftpId,
    })),
    ...databaseTabs.map(tab=>({...tab,active:isDatabase&&tab.active})),
  ];

  const attentionTerminalVisible = !isConnections && !isS3 && !isTools && !isApi && !isArtifactory && !isDatabase && !isEditorActive && !isBrowserActive && !isSftpActive && !activeRemoteFilePath;
  const attentionVisibleIds = attentionTerminalVisible
    ? terminalFullscreenPaneId ? [terminalFullscreenPaneId]
      : activePaneLayout ? paneSessionIds(activePaneLayout) : activeSessionId ? [activeSessionId] : []
    : [];
  const agentAttention = useAgentAttention({
    locked: appLock.status?.locked !== false,
    sessionIds: sessions.map(session => session.id),
    visibleSessionIds: attentionVisibleIds,
    title: id => { const session = sessions.find(item => item.id === id); return session ? terminalName(session) : "终端"; },
    navigate: id => {
      setActiveActivity("sessions");
      setActiveRemoteFilePath(null);
      setTerminalFullscreenPaneId(null);
      handleFocusTerminal(id);
      requestAnimationFrame(() => focusTerminalSession(id));
    },
  });
  for (const tab of workspaceTabs) {
    if (tab.kind === "local" || tab.kind === "ssh") tab.attention = (panes.findLayout(tab.id) ? paneSessionIds(panes.findLayout(tab.id)) : [tab.id]).some(id => agentAttention.pending.has(id));
  }

  const visibleTabOrder = reconcileWorkspaceTabOrder(tabOrder, workspaceTabs);
  const tabRank = new Map(visibleTabOrder.map((id, index) => [id, index]));
  workspaceTabs.sort((a, b) => tabRank.get(a.id)! - tabRank.get(b.id)!);
  const visibleTabOrderKey = JSON.stringify(visibleTabOrder);
  useLayoutEffect(() => {
    // Do not discard restored terminal IDs before the initial session load.
    if (isSessionsLoaded) syncTabOrder(visibleTabOrder);
  }, [visibleTabOrderKey, isSessionsLoaded, syncTabOrder]);

  const tabFocusHistory = useRef<string[]>([]);
  const selectedTabId = isDatabase ? databaseTabs.find(tab=>tab.active)?.id??null : activeEditorId ?? activeBrowserId ?? activeSftpId ?? workspaceTabs.find((tab) => tab.active)?.id ?? null;
  useLayoutEffect(() => {
    if(isDatabase&&!databaseTabs.some(tab=>tab.active))return;
    const next = reconcileWorkspaceTabFocus(tabFocusHistory.current, selectedTabId, workspaceTabs.map((tab) => tab.id));
    tabFocusHistory.current = next.history;
    if (next.activeId === selectedTabId) return;
    const target = workspaceTabs.find((tab) => tab.id === next.activeId);
    if (target) handleSelectTab(target);
    else focusTerminal();
  });

  function handleSelectTab(tab: WorkspaceTabItem) {
    if(tab.kind==="database"){setFileTreeSessionId(null);setActiveActivity("database");databaseWorkspace.current?.select(tab.id);return;}
    setActiveActivity("sessions");
    if (tab.kind === "editor" || tab.kind === "browser" || tab.kind === "sftp") {
      setFileTreeSessionId(null);
      if (tab.kind === "editor") focusEditorTab(tab.id);
      else if (tab.kind === "browser") focusBrowserTab(tab.id);
      else handleFocusSftpTab(tab.id);
      return;
    }
    if (tab.id !== fileTreeSessionId) {
      setFileTreeSessionId(null);
    }
    focusTerminal();
    const layout = panes.findLayoutByTab(tab.id);
    if (layout) {
      const sessionId = paneSessionIds(layout).includes(layout.focusedPaneId)
        ? layout.focusedPaneId
        : paneSessionIds(layout)[0];
      if (sessionId) {
        panes.focusPane(sessionId);
        setActiveSessionId(sessionId);
        if (tab.active) focusTerminalSession(sessionId);
      }
    } else {
      setActiveSessionId(tab.id);
      if (tab.active) focusTerminalSession(tab.id);
    }
  }

  function handleCommandCompleted(sessionId: string) {
    if (!commandNotifications || appLock.status?.locked !== false) return;
    const tabId = paneTabBySession.get(sessionId) ?? sessionId;
    if (!sessions.some((session) => session.id === sessionId)) return;
    const tab = workspaceTabs.find((item) => item.id === tabId);
    if (!tab) return;
    const terminalVisible = !isConnections && !isS3 && !isTools && !isApi && !isArtifactory && !isDatabase && !activeRemoteFilePath;
    if (terminalVisible && tab.active) return;
    commandCompletionNoticesRef.current?.show({ tabId, sessionId, title: tab.title });
  }

  function openCompletedCommand({ tabId, sessionId }: { tabId: string; sessionId: string }) {
    if (appLock.status?.locked !== false) return;
    const currentTabId = paneTabBySession.get(sessionId) ?? sessionId;
    const tab = workspaceTabs.find((item) => item.id === currentTabId || item.id === tabId);
    if (!tab) return;

    setActiveActivity("sessions");
    setActiveRemoteFilePath(null);
    setTerminalFullscreenPaneId(null);
    if (sessions.some((session) => session.id === sessionId)) {
      handleFocusTerminal(sessionId);
    } else {
      handleSelectTab(tab);
    }
  }

  function handleFocusSftpTab(tabId: string) {
    setFileTreeSessionId(null);
    focusSftpTab(tabId);
  }

  async function handleDuplicateTab(tab: WorkspaceTabItem) {
    if(tab.kind==="database"){setActiveActivity("database");databaseWorkspace.current?.duplicate(tab.id);return;}
    if (tab.kind === "editor") { const source = editorTabs.find((item) => item.id === tab.id); if (source) await openTextEditor(source.workspace.source, source.workspace.rootPath ?? source.workspace.initialFile ?? undefined, Boolean(source.workspace.rootPath), undefined, true); return; }
    if (tab.kind === "browser") {
      const source = browserTabs.find((item) => item.id === tab.id);
      void openBrowser(source?.url || undefined).catch((error: Error) => toast(error.message, "error")); return;
    }
    if (tab.kind === "sftp") {
      const source = sftpTabs.find((item) => item.id === tab.id);
      if (source) {
        duplicateSftpTab(source);
        setFileTreeSessionId(null);
        setActiveActivity("sessions");
      }
      return;
    }
    const source = sessions.find((session) => session.id === tab.id);
    if (!source) return;
    if (source.kind === "local") {
      await handleStartLocalSession();
      return;
    }
    if (isJumpServerSource(source.profileId)) {
      try { await startSession({ id: source.profileId }, terminalSize(tab.id) ?? undefined); showTerminalSurface(); }
      catch (error) { toast(error instanceof Error ? error.message : "无法新建资产终端。", "error"); }
      return;
    }
    const profile = profiles.find((item) => item.id === source.profileId);
    if (profile) {
      await handleConnectProfile(profile, terminalSize(tab.id) ?? undefined);
    } else {
      toast("连接配置已不存在，无法新建同一主机的终端。", "error");
    }
  }

  function handleRenameTab(tab: WorkspaceTabItem, name: string) {
    if(tab.kind==="database"){databaseWorkspace.current?.rename(tab.id,name);return;}
    if (tab.kind === "editor") { renameEditorTab(tab.id, name); return; }
    if (tab.kind === "browser") {
      void renameBrowserTab(tab.id, name).catch((error: Error) => toast(error.message, "error"));
    } else if (tab.kind === "sftp") {
      renameSftpTab(tab.id, name);
    } else {
      handleRenameTerminal(tab.id, name);
    }
  }

  async function handleCloseTab(tab: WorkspaceTabItem) {
    if(tab.kind==="database"){setActiveActivity("database");databaseWorkspace.current?.select(tab.id);await databaseWorkspace.current?.close(tab.id);return;}
    if (tab.kind === "editor") { await closeTextEditor(tab.id); return; }
    if (tab.kind === "browser") {
      try { await closeBrowserTab(tab.id); }
      catch (error) { toast(error instanceof Error ? error.message : "关闭浏览器失败。", "error"); }
    } else if (tab.kind === "sftp") {
      closeSftpTab(tab.id);
    } else {
      await handleCloseTerminalWindow(tab.id);
    }
  }

  async function handleCloseTabs(tabs: WorkspaceTabItem[]) {
    if (bulkClosingRef.current) return;
    bulkClosingRef.current = true;
    try {
      // Each running window gets its own decision. Keeping one does not stop
      // the rest of the requested batch from closing.
      for (const tab of tabs) await handleCloseTab(tab);
    } finally {
      bulkClosingRef.current = false;
    }
  }

  const terminalShortcutsAvailable = Boolean(!isEditorActive && activeSession && !isConnections && !isS3 && !isArtifactory && !isDatabase && !isTools && !isApi && !isSftpActive && !isBrowserActive && !activeRemoteFilePath);
  const currentWorkspaceTab = workspaceTabs.find((tab) => tab.active);
  function switchWorkspaceTab(step: number) {
    const id = cycleItem(workspaceTabs.map((tab) => tab.id), currentWorkspaceTab?.id ?? null, step);
    const tab = workspaceTabs.find((item) => item.id === id);
    if (tab) {
      const strip = document.activeElement?.closest(".tab-strip");
      const target = Array.from(strip?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
        .find((element) => element.dataset.tabId === id);
      target?.focus({ preventScroll: true });
      setActiveActivity("sessions");
      handleSelectTab(tab);
    }
  }
  function switchPane(step: number) {
    if (!activePaneLayout) return;
    const id = cycleItem(paneSessionIds(activePaneLayout), activePaneLayout.focusedPaneId, step);
    if (!id) return;
    panes.focusPane(id);
    setActiveSessionId(id);
    if (terminalFullscreenPaneId) setTerminalFullscreenPaneId(id);
  }
  useActionShortcuts({
    openSettings: () => openSettings(),
    newLocalTerminal: handleStartLocalSession,
    newConnection: openCreateProfile,
    showConnections: () => setActiveActivity("connections"),
    toggleSidebar,
    toggleAssistant: () => toggleRightPanel("assistant"),
    toggleZenMode: terminalShortcutsAvailable ? () => setZenMode((value) => !value) : undefined,
    focusTerminal: activeSession ? () => {
      setActiveRemoteFilePath(null); showTerminalSurface();
      requestAnimationFrame(() => focusTerminalSession(activeSession.id));
    } : undefined,
    splitHorizontal: terminalShortcutsAvailable && activeCanSplit ? () => handleSplit("h") : undefined,
    splitVertical: terminalShortcutsAvailable && activeCanSplit ? () => handleSplit("v") : undefined,
    nextPane: terminalShortcutsAvailable && activePaneLayout ? () => switchPane(1) : undefined,
    previousPane: terminalShortcutsAvailable && activePaneLayout ? () => switchPane(-1) : undefined,
    closePane: terminalShortcutsAvailable && activeSession ? () => handleClosePane(activeSession.id) : undefined,
    nextTab: !isTools && !isApi && workspaceTabs.length > 1 ? () => switchWorkspaceTab(1) : undefined,
    previousTab: !isTools && !isApi && workspaceTabs.length > 1 ? () => switchWorkspaceTab(-1) : undefined,
    closeTab: currentWorkspaceTab && (isDatabase ? currentWorkspaceTab.kind==="database" : !isEditorActive && !isConnections && !isS3 && !isArtifactory && !isTools && !isApi && !activeRemoteFilePath) ? () => handleCloseTab(currentWorkspaceTab) : undefined,
  }, appLock.status?.locked);

  function closeHandles() {
    return editorTabs.flatMap((tab) => {
      const handle = editorHandles.current.get(tab.id);
      return handle ? [{ ...handle, prepareClose: () => { focusEditorTab(tab.id); setActiveActivity("sessions"); return handle.prepareClose(); } }] : [];
    });
  }
  const exitSessionIds = useRef<string[]>([]); exitSessionIds.current = visibleSessions.map((session) => session.id);
  const prepareWorkspaceClose = async (title:string) => {
    if (!isSessionsLoaded || closingWindowRef.current) return null;
    closingWindowRef.current = true;
    const tabIds = editorTabs.map((tab) => tab.id).join("\n");
    const sessionIds = visibleSessions.map((session) => session.id);
    const remote = remoteCleanupTargets(sessionIds);
    let databasePlan:Awaited<ReturnType<DatabaseWorkspaceHandle["prepareWindowClose"]>>=null;
    try {
      if(databaseVisited&&!databaseWorkspace.current)throw new Error("数据库工作区正在加载，请稍后关闭。");
      if(databaseTabs.length)setActiveActivity("database");
      if(databaseWorkspace.current){databasePlan=await databaseWorkspace.current.prepareWindowClose();if(!databasePlan){closingWindowRef.current=false;return null;}}
      const prepared = await prepareEditorWindowClose({
        editors: closeHandles(),
        allowed: () => !editorLocked.current && editorTabsRef.current.map((tab) => tab.id).join("\n") === tabIds && exitSessionIds.current.join("\n") === sessionIds.join("\n"),
        confirmTerminals: () => confirmClose(sessionIds, title, remote, true),
        commit: async () => {
          await Promise.all(sessionIds.map((id) => closeSession(id, remote.has(id))));
          for (const tab of editorTabs) await closeEditorWorkspace(tab.workspace.id);
          for (const tab of browserTabs) await closeBrowserTab(tab.id);
          await aiChat.flush();
          if (initialWorkspace) await discardDetachedWorkspace();
        },
      });
      if (!prepared) { databasePlan?.cancel();closingWindowRef.current = false; return null; }
      const database=databasePlan;
      const valid=()=>prepared.valid()&&(!database||database.valid());
      return {valid,cancel:()=>{database?.cancel();prepared.cancel();closingWindowRef.current=false;},commit:async()=>{
        if(!valid())throw new Error("工作内容已变化，请重新确认关闭。");
        // Database failure must leave SSH/editor resources intact.
        await database?.commit();if(!prepared.valid())throw new Error("编辑工作内容已变化，窗口保持打开，请重新确认。");await prepared.commit();
      }};
    } catch (error) { databasePlan?.cancel();closingWindowRef.current = false; throw error; }
  };
  const applicationExitPending = useApplicationExit(()=>prepareWorkspaceClose("退出应用"), () => {
    databaseWorkspace.current?.cancelWindowClose();
    for (const handle of editorHandles.current.values()) handle.cancelClose();
    cancelTerminalClose();
  }, appLock.status?.locked !== false);
  windowCloseRef.current = async () => {
    if (applicationExitPending.current||closingWindowRef.current) return false;
    if (!isSessionsLoaded) { toast("工作区正在加载，请稍后关闭。", "info"); return false; }
    const prepared=await prepareWorkspaceClose("应用窗口");
    if(!prepared)return false;
    try {await prepared.commit();return true;}finally{prepared.cancel();}
  };
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let pending = false;
    const listener = appWindow.onCloseRequested((event) => {
      event.preventDefault();
      if (pending) return;
      pending = true;
      void windowCloseRef.current().then(async (closed) => {
        if (closed) {
          // close() would emit another close request through this listener.
          // The sessions have already been confirmed and closed here.
          await appWindow.destroy();
        }
      }).catch((error: unknown) => {
        toast(error instanceof Error ? error.message : "关闭窗口失败，请重试。", "error");
      }).finally(() => { pending = false; });
    });
    return () => { void listener.then((dispose) => dispose()); };
  }, []);

  async function handleDetachTab(tab: WorkspaceTabItem) {
    if(tab.kind==="database"){
      const sessionId=databaseSessionId(tab.id);
      if(!sessionId)return;
      try{
        const { detachDatabaseTab } = await import("../database/detachSource");
        const snapshot=databaseWorkspace.current?.beginDetach(tab.id);
        if(!snapshot)throw new Error("数据库页面尚未准备好，原标签保留。");
        const result=await detachDatabaseTab(sessionId,tab.title,Boolean(tab.running),{
          listSessions:databaseApi.listDatabaseSessions,
          prepare:target=>databaseApi.prepareDatabaseHandoff(target,snapshot),
          abort:databaseApi.abortDatabaseHandoff,
          status:databaseApi.getDatabaseHandoffStatus,
          open:request=>openDetachedDatabaseWorkspace({parentLabel:windowLabel,...request}),
        });
        if(!result.ok){databaseWorkspace.current?.abortDetach(tab.id);throw new Error(result.message);}
        addWorkspace(result.workspace);
        databaseWorkspace.current?.forget(tab.id);
      }catch(error){databaseWorkspace.current?.abortDetach(tab.id);toast(error instanceof Error?error.message:"数据库标签移窗失败，原标签保留。","error");}
      return;
    }
    try {
      if (tab.kind === "editor") {
        if (detachingEditors.current.has(tab.id) || editorHandoffPending || editorLocked.current) return;
        const source = editorTabs.find((item) => item.id === tab.id); const handle = editorHandles.current.get(tab.id);
        if (!source || !handle) return;
        detachingEditors.current.add(tab.id);
        try {
          const committed = await transferEditorWorkspace(source, handle, {
            allowed: () => !editorLocked.current && !closingWindowRef.current,
            start: detachEditorWorkspace, opened: addWorkspace,
            wait: (id) => waitEditorHandoff(id, false), finish: finishEditorHandoff,
          });
          if (committed) { editorReferences.current.delete(tab.id); persistEditorReferences(); closeEditorTab(tab.id); }
        } finally { detachingEditors.current.delete(tab.id); }
        return;
      }
      if (tab.kind === "browser") { await detachBrowserTab(tab.id); return; }
      const parentLabel = "main";
      if (tab.kind === "sftp") {
        const sftpTab = sftpTabs.find((item) => item.id === tab.id);
        if (!sftpTab) return;
        const workspace = await openDetachedSftpWorkspace({
          parentLabel,
          profileId: sftpTab.profileId,
          asset: sftpTab.asset,
          remotePath: sftpTab.remotePath,
          localPath: sftpTab.localPath,
          title: tab.title,
        });
        addWorkspace(workspace);
        closeSftpTab(tab.id);
        return;
      }
      const layout = panes.findLayoutByTab(tab.id);
      const sessionIds = layout ? paneSessionIds(layout) : [tab.id];
      await flushAgentAttention(sessionIds);
      const workspace = await openDetachedTerminalWorkspace({
        commandOutputs: exportCommandOutputs(sessionIds),
        parentLabel,
        title: tab.title,
        terminal: {
          tabSessionId: tab.id,
          sessionIds,
          runningSessionIds: sessionIds.filter((id) => commandActivity.has(id)),
          layout,
          autoTitle: !terminalNames[tab.id],
        },
      });
      addWorkspace(workspace);
      // The detached window builds its own terminals for these sessions. The
      // sessions stay alive on the backend, so nothing else would tell this
      // window to let go of the instances it is no longer showing.
      for (const id of sessionIds) {
        releaseTerminal(id);
        forgetSession(id);
      }
      if (sessionIds.includes(terminalFullscreenPaneId ?? "")) {
        setTerminalFullscreenPaneId(null);
      }
      if (sessionIds.includes(fileTreeSessionId ?? "")) {
        setFileTreeSessionId(null);
      }
      if (sessionIds.includes(activeSessionId ?? "")) {
        const next = visibleSessions.find((session) => !sessionIds.includes(session.id));
        setActiveSessionId(next?.id ?? null);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "无法移至新窗口。", "error");
    }
  }

  const managedProfiles: ConnectionProfile[] = [...profiles, ...rdp.profiles, ...smbProfiles.map(smbConnectionProfile), ...jumpservers.profiles.map(jumpServerConnectionProfile)];
  const recentProfiles = recentIds
    .map((id) => managedProfiles.find((profile) => profile.id === id))
    .filter((profile): profile is ConnectionProfile => Boolean(profile))
    .slice(0, recentConnectionsLimit);

  const sidebarContent =
    !["sessions", "sftp", "s3"].includes(sidebarContext ?? "") ? null : sidebarContext === "sftp" ? (
        <SftpConnectionSidebar profiles={profiles} selectedId={activeSftpTab?.profileId} loading={isLoading} error={errorMessage}
          openSshProfileIds={openSshProfileIds}
          onOpen={handleOpenSftpFromTerminal} onOpenTerminal={profile => void handleOpenSftpTerminal(profile)}
          onCreate={(initialTags, initialFolder) => setEditorState({ mode: "create", profile: null, initialTags, initialFolder, initialConnectionType: "sftp" })}
          onEdit={openEditProfile} onClone={profile => setEditorState({ mode: "create", profile })}
          onDelete={profile => handleDeleteProfile(profile.id)} onRenameFolder={handleRenameConnectionFolder} onRenameTag={handleRenameConnectionTag} />
      ) : isS3 ? (
        <S3ProfileSidebar
          errorMessage={s3Profiles.errorMessage}
          isLoading={s3Profiles.isLoading}
          onCreate={() => setS3EditorState({ mode: "create", profile: null })}
          onDelete={setS3ProfileDeleteTarget}
          onEdit={(profile) => setS3EditorState({ mode: "edit", profile })}
          onOpen={openS3Profile}
          onQueryChange={s3Profiles.setQuery}
          onSelect={(id) => {
            const profile = s3Profiles.profiles.find((item) => item.id === id);
            if (profile) openS3Profile(profile);
          }}
          onToggleFavorite={(id) => void s3Profiles.toggleFavorite(id)}
          profiles={s3Profiles.filteredProfiles}
          query={s3Profiles.query}
          selectedProfileId={activeS3ProfileId}
          totalCount={s3Profiles.profiles.length}
        />
      ) : (
        <SessionTree
          remoteDesktops={rdp.sessions.length ? <RdpSessionList sessions={rdp.sessions} onFocus={(id) => rdpAction(focusRdpSession(id))}
            onClose={(id) => rdpAction(closeRdpSession(id))} onReconnect={reconnectRdp} onRemove={rdp.dismissSession} /> : null}
          sessions={visibleSessions}
          sftpTabs={sftpTabs}
          terminalNames={Object.fromEntries(visibleSessions.map((session) => [session.id, terminalName(session)]))}
          paneNames={paneNames}
          paneLayouts={panes.layouts}
          activeSessionId={activeSessionId}
          activeSftpId={isSftpActive ? activeSftpId : null}
          profiles={profiles}
          recentProfiles={recentProfiles}
          onConnectRecent={connectManagedProfile}
          onFocusTerminal={handleFocusTerminal}
          onNewTerminal={handleNewTerminalForNode}
          onOpenSftp={handleOpenSftpFromTerminal}
          activeAssetProfileId={activeSessionProfile && sftpAssetForActiveTerminal(activeSessionProfile)
            ? activeSessionProfile.id : undefined}
          onOpenSshTerminal={(profile) => void handleOpenSftpTerminal(profile)}
          onFocusSftp={handleFocusSftpTab}
          onCloseSftp={closeSftpTab}
          onOpenForward={handleOpenForwardForNode}
          onOpenFileList={handleOpenFileListForNode}
          onCloseSession={handleClosePane}
          onCloseTerminalWindow={handleCloseTerminalWindow}
          onRenameTerminal={handleRenameTerminal}
          onRenamePane={handleRenamePane}
          onDisconnectNode={handleDisconnectNode}
          onOpenConnections={() => setActiveActivity("connections")}
        />
      );

  const rightPanelContent =
    rightPanel === "assistant" ? (
      <AiChat
        chat={aiChat}
        config={aiConfig}
        currentServer={aiCurrentServer}
        locked={appLock.status?.locked ?? true}
        servers={profiles.map(p=>({id:p.id,name:p.name}))}
        references={[...profiles.map(p => "服务器 · " + p.name), ...visibleSessions.map(s => "终端 · " + terminalName(s))]}
        layout="panel"
        dockPosition={assistantDock.position}
        onDockPositionChange={assistantDock.setPosition}
        onClose={() => setRightPanel(null)}
        onOpenConfig={() => setIsAiConfigOpen(true)}
        onManageMcp={() => openSettings("ai")}
        onTakeOverSession={async (session) => { await attachSession(session); showTerminalSurface(); }}
      />
    ) : rightPanel === "hosttools" ? (
      <HostToolsPanel
        profileId={activeSession?.kind === "ssh" ? activeSession.profileId : null}
        targetLabel={activeSession ? activeSessionLabel || activeSession.title : null}
        onClose={() => setRightPanel(null)}
      />
    ) : null;

  const fileTreeSession =
    fileTreeSessionId && fileTreeSessionId === activeSessionId
      ? activeSession
      : null;
  const fileTreeProfile =
    fileTreeSessionId && fileTreeSessionId === activeSessionId && activeSession?.kind === "ssh"
      ? (profiles.find((profile) => profile.id === activeSession.profileId) ?? null)
      : null;
  const isLocalFileTree = fileTreeSession?.kind === "local";
  const terminalSurface = (
    <TerminalWorkspace
      activeSession={activeSession}
      copyOnSelect={copyOnSelect}
      fontFamily={fontFamily}
      fontSize={fontSize}
      letterSpacing={letterSpacing}
      lineHeight={lineHeight}
      getBacklog={getBacklog}
      gpuAcceleration={gpuAcceleration}
      backgroundAlpha={terminalBgOpacity / 100}
      hasWallpaper={hasTerminalWallpaper}
      rightClick={rightClick}
      hasProfiles={managedProfiles.length > 0}
      recentProfiles={recentProfiles}
      onConnectProfile={connectManagedProfile}
      onOpenConnections={() => setActiveActivity("connections")}
      onCreateProfile={openCreateProfile}
      onFontSizeChange={setFontSize}
      onResize={resizeSession}
      onStartLocalSession={handleStartLocalSession}
      onTerminalKey={handleTerminalKey}
      onWrite={writeToSession}
      subscribeOutput={subscribeOutput}
    />
  );

  let mainSurface: ReactNode;
  if (isTools || isApi) {
    mainSurface = null;
  } else if (isConnections) {
    mainSurface = jumpServerOpen ? (
      <JumpServerWorkspace sidebarVisible={!sidebarCollapsed} profile={jumpservers.profiles.find((p) => p.id === jumpServerOpen) ?? null}
        loading={jumpservers.loading} error={jumpservers.error}
        onBack={() => setJumpServerOpen(null)} onCreate={() => setJumpServerEditor({ profile: null })}
        onEdit={() => { const profile = jumpservers.profiles.find((p) => p.id === jumpServerOpen); if (profile) setJumpServerEditor({ profile }); }}
        onDelete={() => { const profile = jumpservers.profiles.find((p) => p.id === jumpServerOpen); if (profile) setJumpServerDelete(profile); }}
        onTerminal={async (session) => {
        try { await attachSession(session); showTerminalSurface(); }
        catch (error) { await closeSession(session.id).catch(() => undefined); throw error; }
      }} />
    ) : (
      <SessionManager
        sidebarVisible={!sidebarCollapsed}
        onCreateJumpServer={(initialFolder) => setJumpServerEditor({ profile: null, initialFolder })}
        groupRequest={connectionGroupRequest}
        onGroupRequestHandled={(requestId) => setConnectionGroupRequest((current) => current?.requestId === requestId ? null : current)}
        profiles={managedProfiles}
        recentIds={recentIds}
        recentLimit={recentConnectionsLimit}
        activeSessionCount={visibleSessions.length + rdp.sessions.filter((s) => !["closed", "failed"].includes(s.status)).length}
        isLoading={isLoading || jumpservers.loading}
        errorMessage={errorMessage ?? rdp.error ?? jumpservers.error}
        onConnect={connectManagedProfile}
        onOpenSftp={handleOpenSftpForProfile}
        onCreate={(initialTags, initialFolder) => setEditorState({ mode: "create", profile: null, initialTags, initialFolder })}
        onCreateSftp={(initialTags, initialFolder) => setEditorState({ mode: "create", profile: null, initialTags, initialFolder, initialConnectionType: "sftp" })}
        onCreateRdp={(initialTags, initialFolder) => setRdpEditor({ profile: null, initialTags, initialFolder })}
        onCreateSmb={(initialTags, initialFolder) => setSmbEditor({ profile: null, initialTags, initialFolder })}
        onDisconnectSmb={(profile) => { if (isSmbProfile(profile)) void unmapSmbProfile(profile.id).then(() => toast(`${profile.driveLetter}: 已断开`, "success")).catch((e: Error) => toast(e.message, "error")); }}
        onEdit={editManagedProfile}
        onClone={(profile) => {
          if (isJumpServerProfile(profile)) setJumpServerEditor({ profile, clone: true });
          else if (isRdpProfile(profile)) setRdpEditor({ profile, clone: true });
          else if (isSmbProfile(profile)) setSmbEditor({ profile, clone: true });
          else setEditorState({ mode: "create", profile });
        }}
        onDelete={(profile) => { if (isJumpServerProfile(profile)) setJumpServerDelete(profile); else if (isRdpProfile(profile)) setRdpDeleteTarget(profile); else if (isSmbProfile(profile)) setSmbDeleteTarget(profile); else handleDeleteProfile(profile.id); }}
        onRenameFolder={handleRenameConnectionFolder}
        onRenameTag={handleRenameConnectionTag}
      />
    );
  } else if (isDatabase) {
    mainSurface = null;
  } else if (isArtifactory) {
    mainSurface = <ArtifactoryWorkspace sidebarVisible={!sidebarCollapsed} />;
  } else if (isS3) {
    mainSurface = (
      <S3Workspace
        activeProfileId={activeS3ProfileId}
        onActivate={(profileId) => {
          setActiveS3ProfileId(profileId);
          s3Profiles.setSelectedProfileId(profileId);
        }}
        onClose={closeS3Tab}
        downloadConcurrency={s3DownloadConcurrency}
        profiles={s3Profiles.profiles}
        tabProfileIds={s3TabProfileIds}
        uploadConcurrency={s3UploadConcurrency}
      />
    );
  } else if (isEditorActive) {
    mainSurface = null;
  } else if (isBrowserActive) {
    mainSurface = null;
  } else if (isSftpActive && activeSftpTab) {
    mainSurface = null;
  } else if (!terminalFullscreenPaneId && (fileTreeProfile || isLocalFileTree)) {
    mainSurface = (
      <TerminalFileLayout
        sidebarVisible={!sidebarCollapsed}
        onSidebarVisibleChange={(visible) => setSidebarCollapsed(!visible)}
        fileTree={
          fileTreeProfile ? (
            <RemoteFileTree
              activeFilePath={activeRemoteFilePath}
              onClose={() => setSidebarCollapsed(true)}
              onFileRemoved={handleCloseRemoteFile}
              onFileRenamed={handleRenameRemoteFile}
              onOpenFile={(entry, rootPath) => handleOpenRemoteFile(entry.path, rootPath)}
              profileId={fileTreeProfile.id}
            />
          ) : (
            <LocalFileTree
              activeFilePath={activeRemoteFilePath}
              onClose={() => setSidebarCollapsed(true)}
              onFileRemoved={handleCloseRemoteFile}
              onFileRenamed={handleRenameRemoteFile}
              onOpenFile={(entry, rootPath) => handleOpenRemoteFile(entry.path, rootPath)}
            />
          )
        }
        terminal={
          activeRemoteFilePath ? (
            <RemoteFileEditor
              activePath={activeRemoteFilePath}
              editorOptions={editorSettings.options}
              filePaths={openRemoteFilePaths}
              fileSystem={isLocalFileTree ? "local" : "remote"}
              key={`${isLocalFileTree ? "local" : "remote"}:${fileTreeSessionId ?? ""}`}
              onCloseFile={handleCloseRemoteFile}
              onSelectFile={handleOpenRemoteFile}
              onShowTerminal={() => setActiveRemoteFilePath(null)}
              profileId={fileTreeProfile?.id ?? "local"}
            />
          ) : (
            terminalSurface
          )
        }
      />
    );
  } else if (activePaneLayout) {
    mainSurface = (
      <PaneGrid
        attentionSessionIds={agentAttention.pending}
        layout={activePaneLayout}
        focusedPaneId={activePaneLayout.focusedPaneId}
        zoomedPaneId={terminalFullscreenPaneId}
        sessions={sessions}
        getBacklog={getBacklog}
        subscribeOutput={subscribeOutput}
        onTerminalKey={handleTerminalKey}
        onPaneData={(id, data) => writeToSession(id, data)}
        onPaneResize={(id, size) => void resizeSession(id, size)}
        onFocusPane={(sessionId) => {
          panes.focusPane(sessionId);
          setActiveSessionId(sessionId);
        }}
        onRatios={panes.setRatios}
        fontSize={fontSize}
        fontFamily={fontFamily}
        letterSpacing={letterSpacing}
        lineHeight={lineHeight}
        copyOnSelect={copyOnSelect}
        rightClick={rightClick}
        gpuAcceleration={gpuAcceleration}
        backgroundAlpha={terminalBgOpacity / 100}
        hasWallpaper={hasTerminalWallpaper}
        onFontSizeChange={setFontSize}
      />
    );
  } else {
    mainSurface = terminalSurface;
  }

  function handleOpenBrowser() {
    void openBrowser().catch((error: Error) => toast(error.message, "error"));
  }
  async function searchDatabasePalette(query:string,signal:AbortSignal){
    if(!databasePalette||!isDatabase)return [];
    const groups=await searchPaletteCatalog(databasePalette.sessions,databasePalette.profiles,databasePalette.engineInfos,query,()=>signal.aborted===false,signal);
    if(signal.aborted)return [];
    const objects=mergeDatabaseObjectGroups(groups,[],200);
    const actions={
      open:()=>handleSelectActivity("database"),
      connect:()=>{},
      edit:()=>{},
      selectSession:()=>{},
      run:()=>{},
      openObject:(session:import("../models/database").DatabaseSession,schema:string|null,table:string)=>{setActiveActivity("database");void databaseWorkspace.current?.openPaletteItem("object",table,{sessionId:session.id,schema,table});},
      openSaved:()=>{},
      openHistory:()=>{},
    };
    return databasePaletteItems({...databasePalette,objects,selectedSessionId:databasePalette.selectedSessionId},actions).filter(item=>item.id.startsWith("database:object:"));
  }
  async function refreshDatabasePalette(){
    const generation=++databasePaletteEpoch.current;
    try{
      const [profileList,sessionList,infos,savedPage,historyPage]=await Promise.all([
        databaseApi.listDatabaseProfiles(),databaseApi.listDatabaseSessions(),databaseApi.listDatabaseCapabilities(),
        databaseApi.listSavedDatabaseQueries({profileId:null,search:"",cursor:null,limit:100}),
        databaseApi.listDatabaseHistory({profileId:null,search:"",cursor:null,limit:100}),
      ]);
      if(generation!==databasePaletteEpoch.current)return;
      setDatabasePaletteEngineInfos(infos);
      const activeTab=databaseTabs.find(tab=>tab.active)??databaseTabs[0];
      const selectedSession=sessionList.find(item=>item.id===databaseSessionId(activeTab?.id??""));
      const objects:{session:import("../models/database").DatabaseSession;schema:string|null;objects:ReadonlyArray<import("../database/catalogView").CatalogObject>}[]=[];
      const sessions=sessionList.slice(0,8);
      await Promise.all(sessions.map(async session=>{
        const profile=profileList.find(item=>item.id===session.profileId);
        if(!profile||!paletteConnectionAvailable(profile,infos))return;
        try{
          const groups=await loadPaletteCatalog(session);
          for(const group of groups){
            if(objects.length>=200)break;
            objects.push({session,...group,objects:group.objects.slice(0,Math.max(0,200-objects.reduce((sum,item)=>sum+item.objects.length,0)))});
          }
        }catch{/* A single inaccessible connection must not hide the rest of the palette. */}
      }));
      if(generation!==databasePaletteEpoch.current)return;
      setDatabasePalette({profiles:profileList,sessions:sessionList,selectedSessionId:selectedSession?.id??"",objects,saved:savedPage.items.map(item=>({id:item.id,profileId:item.profileId,name:item.name})),history:historyPage.items,engineInfos:infos});
    }catch(error){if(generation===databasePaletteEpoch.current&&isDatabase)toast(error instanceof Error?error.message:"数据库命令索引无法读取。","error");}
  }

  useEffect(()=>{
    if(!isPaletteOpen){databasePaletteEpoch.current++;return;}
    void refreshDatabasePalette();
  },[isPaletteOpen]);

  function openConnectionGroup(scope: ConnectionGroupRequest["scope"]) {
    setJumpServerOpen(null);
    setActiveActivity("connections");
    setConnectionGroupRequest({ scope, requestId: ++connectionGroupSequence.current });
  }

  function buildPaletteItems(): PaletteItem[] {
    const editor = activeEditorId ? editorHandles.current.get(activeEditorId) : undefined;
    const editorItems: PaletteItem[] = editor ? editor.commands().filter((item) => !item.disabled).map((item) => ({ id: `editor-command:${item.id}`, label: item.label, hint: item.hint ?? "编辑器", icon: "fileCode", keywords: `editor 编辑器 ${item.id}`, run: () => editor.execute(item.id) })) : [];
    const items: PaletteItem[] = [
      ...editorItems,
      { id: "editor:new", label: "新建文本编辑器", hint: "编辑器", icon: "editor", keywords: "editor monaco text 文本", run: () => void openTextEditor() },
      { id: "editor:file", label: "打开本地文件", hint: "编辑器", icon: "fileInput", keywords: "editor file 文件", run: () => void chooseTextEditor(false) },
      { id: "editor:folder", label: "打开本地文件夹", hint: "编辑器", icon: "folderOpen", keywords: "editor folder 文件夹", run: () => void chooseTextEditor(true) },
      { id: "act:new-rdp", label: "新建 RDP 远程桌面", hint: "连接", icon: "monitor", keywords: "windows remote desktop 远程桌面", run: () => setRdpEditor({ profile: null }) },
      ...(supportsSmb ? [{ id: "act:new-smb", label: "新建网络共享", hint: "连接", icon: "folder" as const,
        keywords: "smb unc network drive 共享盘 映射盘符", run: () => setSmbEditor({ profile: null }) }] : []),
      ...rdp.sessions.filter((s) => s.status === "connected").map((session): PaletteItem => ({ id: `rdp-focus:${session.id}`, label: `打开桌面窗口 · ${session.title}`, hint: "活动会话", icon: "monitor", keywords: "rdp focus desktop", run: () => rdpAction(focusRdpSession(session.id)) })),
      { id: "act:browser", label: "打开浏览器", hint: "工具", icon: "globe", keywords: "browser webview web 网页 浏览器", run: handleOpenBrowser },
      { id: "act:new-local", label: "新建本地终端", hint: "终端", icon: "terminalTool", keywords: "local shell", run: () => void handleStartLocalSession() },
      { id: "act:new-ssh", label: "新建 SSH 连接", hint: "连接", icon: "ssh", keywords: "profile server", run: openCreateProfile },
      { id: "act:jumpserver", label: "新建 JumpServer 连接", hint: "连接", icon: "stackedHexagon", keywords: "jumpserver 堡垒机 资产", run: () => setJumpServerEditor({ profile: null }) },
      { id: "act:connections", label: "打开连接管理", hint: "导航", icon: "connections", keywords: "connections profiles", run: () => setActiveActivity("connections") },
      { id: "act:api", label: "打开 API 测试", hint: "导航", icon: "code", keywords: "api http 接口 请求 测试", run: () => handleSelectActivity("api") },
      { id: "act:database", label: "打开数据库", hint: "导航", icon: "database", keywords: "database sql postgres mysql sqlite 数据库", run: () => handleSelectActivity("database") },
      { id: "act:sessions", label: "打开活动会话", hint: "导航", icon: "sessions", keywords: "sessions terminal", run: () => handleSelectActivity("sessions") },
      { id: "act:s3", label: "打开 S3 对象浏览器", hint: "导航", icon: "bucket", keywords: "object storage", run: () => { setActiveActivity("s3"); } },
      { id: "act:sftp-library", label: "打开 SFTP 连接库", hint: "导航", icon: "folder", keywords: "sftp files 文件 连接库", run: () => handleSelectActivity("sftp") },
      { id: "act:new-s3", label: "新建 S3 配置", hint: "对象存储", icon: "bucket", keywords: "object storage profile", run: () => { setActiveActivity("s3"); setS3EditorState({ mode: "create", profile: null }); } },
      { id: "act:terminal-surface", label: "显示终端", hint: "导航", icon: "terminalTool", keywords: "terminal shell", run: () => { setActiveRemoteFilePath(null); showTerminalSurface(); } },
      { id: "act:assistant", label: rightPanel === "assistant" ? "关闭 AI 助手" : "打开 AI 助手", hint: "面板", icon: "bot", keywords: "ai assistant", run: () => toggleRightPanel("assistant") },
      ...(["left", "right", "bottom"] as const).map((position) => ({
        id: `act:assistant-dock-${position}`, label: `AI 助手停靠在${position === "left" ? "左侧" : position === "right" ? "右侧" : "底部"}`,
        hint: "布局", icon: "bot" as const, keywords: `ai assistant dock ${position} 停靠 位置`,
        run: () => { assistantDock.setPosition(position); setRightPanel("assistant"); },
      })),
      { id: "act:ai-config", label: "配置 AI 助手", hint: "设置", icon: "bot", keywords: "ai api model", run: () => setIsAiConfigOpen(true) },
      ...(sidebarContext === null ? [] : [{ id: "act:sidebar", label: sidebarCollapsed ? "展开侧栏详情" : "收起侧栏详情", hint: "布局", icon: "panelLeft" as const, keywords: "sidebar", run: toggleSidebar }]),
      { id: "act:zen", label: zenMode ? "退出禅模式" : "进入禅模式", hint: "保留分屏", icon: "panelLeft", keywords: "zen focus 隐藏界面", run: () => setZenMode((value) => !value) },
      { id: "act:theme-dark", label: "主题：深色", hint: "外观", icon: "moon", keywords: "theme dark", run: () => setThemeMode("dark") },
      { id: "act:theme-light", label: "主题：浅色", hint: "外观", icon: "sun", keywords: "theme light", run: () => setThemeMode("light") },
      { id: "act:theme-system", label: "主题：跟随系统", hint: "外观", icon: "system", keywords: "theme system", run: () => setThemeMode("system") },
    ];
    items.push(
      { id: "act:tools", label: "打开工具箱", icon: "toolbox", keywords: "tools toolbox", run: () => openTools() },
      ...TOOL_CATALOG.map((tool): PaletteItem => ({
        id: `tool:${tool.id}`, label: tool.label, hint: "工具箱", icon: "toolbox",
        keywords: tool.keywords, run: () => openTools(tool.id),
      })),
    );
    items.push(...connectionActionPaletteItems(managedProfiles, { onOpen: connectManagedProfile, onEdit: editManagedProfile }));
    items.push(...connectionGroupPaletteItems(managedProfiles, openConnectionGroup));
    if(databasePalette)databasePaletteItems({...databasePalette,engineInfos:databasePaletteEngineInfos},{
      open:()=>handleSelectActivity("database"),
      connect:profile=>{setActiveActivity("database");void databaseWorkspace.current?.openProfile(profile.id);},
      edit:profile=>{setActiveActivity("database");void databaseWorkspace.current?.editProfile(profile.id);},
      selectSession:session=>{setActiveActivity("database");databaseWorkspace.current?.select(`database:${session.id}`);},
      run:action=>{setActiveActivity("database");databaseWorkspace.current?.paletteAction(action);},
      openObject:(session,schema,table)=>{setActiveActivity("database");void databaseWorkspace.current?.openPaletteItem("object",table,{sessionId:session.id,schema,table});},
      openSaved:(id,session)=>{setActiveActivity("database");void databaseWorkspace.current?.openPaletteItem("saved",id,{sessionId:session?.id});},
      openHistory:(id,session)=>{setActiveActivity("database");void databaseWorkspace.current?.openPaletteItem("history",id,{sessionId:session?.id});},
    }).forEach(item=>items.push(item));
    for (const category of SETTINGS_CATEGORIES) {
      if (category.id === "s3" && !navigationIcons.includes("s3")) continue;
      if (category.id === "ai" && !navigationIcons.includes("assistant")) continue;
      items.push({
        id: `act:settings-${category.id}`,
        label: `设置：${category.label}`,
        hint: "设置",
        icon: category.icon,
        keywords: category.keywords,
        run: () => openSettings(category.id),
      });
    }
    for (const definition of getShortcutDefinitions()) {
      const binding = formatShortcut(getShortcutBinding(definition.id));
      items.push({
        id: `shortcut:${definition.id}`,
        label: `快捷键：${definition.label}`,
        hint: binding,
        icon: "command",
        keywords: `${definition.description} ${binding} ${definition.id}`,
        run: () => openSettings("shortcuts"),
      });
    }
    if (appLock.status?.settings.enabled && !appLock.status.locked) {
      items.push({
        id: "act:lock-app",
        label: "立即锁定应用",
        hint: formatShortcut(getShortcutBinding("lockApp")),
        icon: "shield",
        keywords: "lock security 锁屏",
        run: () => void appLock.lock(),
      });
    }
    if (activeSession && !isTools && !isApi) {
      items.push({
        id: "act:focus-active-terminal",
        label: "聚焦当前终端",
        hint: "终端",
        icon: "terminalTool",
        keywords: "focus terminal",
        run: () => { setActiveRemoteFilePath(null); showTerminalSurface(); },
      });
      items.push({
        id: "act:terminal-fullscreen",
        label: terminalFullscreenPaneId ? "恢复终端视图" : "终端全屏",
        hint: "终端",
        icon: terminalFullscreenPaneId ? "restore" : "maximize",
        keywords: "fullscreen focus pane 最大化 全屏 聚焦",
        run: toggleTerminalFullscreen,
      });
      if (activeCanSplit) {
        items.push({
          id: "act:split-h",
          label: "左右分屏（同一主机）",
          hint: "终端",
          icon: "splitH",
          keywords: "split vertical 分屏 拆分",
          run: () => void handleSplit("h"),
        });
        items.push({
          id: "act:split-v",
          label: "上下分屏（同一主机）",
          hint: "终端",
          icon: "splitV",
          keywords: "split horizontal 分屏 拆分",
          run: () => void handleSplit("v"),
        });
      }
      items.push({
        id: "act:reconnect",
        label: "重连当前会话",
        hint: "终端",
        icon: "refresh",
        keywords: "reconnect 重连",
        run: handleReconnectActiveSession,
      });
      if (activeSession.status === "reconnecting") {
        items.push({
          id: "act:cancel-reconnect",
          label: "取消当前终端重连",
          hint: "终端",
          icon: "stop",
          keywords: "cancel reconnect",
          run: () => cancelReconnect(activeSession.id),
        });
      }
      items.push({
        id: "act:close-session",
        label: "关闭当前终端",
        hint: "终端",
        icon: "close",
        keywords: "close 关闭",
        run: () => void handleClosePane(activeSession.id),
      });
      if (!isJumpServerSource(activeSession.profileId)) items.push({
        id: "act:file-list-current",
        label: "打开当前文件列表",
        hint: "文件",
        icon: "tree",
        keywords: "explorer files local remote",
        run: () => {
          if (activeSession.kind === "local") void openTextEditor({ kind: "local" }, undefined, true);
          else if (activeSessionProfile) void openTextEditor({ kind: "sftp", profileId: activeSessionProfile.id }, undefined, true);
        },
      });
      if (activeSessionProfile) {
        items.push({
          id: "act:sftp-current",
          label: `打开 SFTP · ${sftpAssetForActiveTerminal(activeSessionProfile)?.address ?? activeSessionProfile.name}`,
          hint: "终端",
          icon: "folder",
          keywords: "sftp 文件",
          run: () => handleOpenSftpFromTerminal(activeSessionProfile),
        });
        items.push({
          id: "act:forward-current",
          label: `端口转发 · ${activeSessionProfile.name}`,
          hint: "终端",
          icon: "forward",
          keywords: "forward tunnel 转发 隧道",
          run: () =>
            setForwardTarget({ sessionId: activeSession.id, profile: activeSessionProfile }),
        });
        items.push({
          id: "act:hosttools-current",
          label: rightPanel === "hosttools" ? "关闭主机工具" : "打开主机工具",
          hint: "终端",
          icon: "toolbox",
          keywords: "host tools monitor logs",
          run: () => toggleRightPanel("hosttools"),
        });
      }
    }
    for (const session of visibleSessions) {
      items.push({
        id: `term:${session.id}`,
        label: `切换终端：${terminalName(session)}`,
        hint: "终端",
        icon: session.kind === "ssh" ? "ssh" : "terminalTool",
        keywords: `${session.title} ${session.status} terminal pane`,
        run: () => handleFocusTerminal(session.id),
      });
    }
    for (const tab of sftpTabs) {
      items.push({
        id: `sftpx:${tab.id}`,
        label: `切换 SFTP：${tab.title}`,
        hint: "SFTP",
        icon: "folder",
        keywords: "sftp file transfer",
        run: () => { setActiveActivity("sessions"); focusSftpTab(tab.id); },
      });
      items.push({
        id: `sftpx-close:${tab.id}`,
        label: `关闭 SFTP：${tab.title}`,
        hint: "SFTP",
        icon: "close",
        keywords: "sftp close",
        run: () => closeSftpTab(tab.id),
      });
    }
    for (const tab of workspaceTabs) {
      if(tab.detachable!==false)items.push({
        id: `workspace:detach:${tab.id}`,
        label: `移至独立窗口：${tab.title}`,
        hint: tab.kind === "database" ? "SQL" : tab.kind === "browser" ? "浏览器" : tab.kind === "sftp" ? "SFTP" : "终端",
        icon: "externalWindow",
        keywords: "detach external window 新窗口",
        run: () => void handleDetachTab(tab),
      });
      items.push({
        id: `workspace:duplicate:${tab.id}`,
        label: `新建同类标签：${tab.title}`,
        hint: tab.kind === "database" ? "SQL" : tab.kind === "browser" ? "浏览器" : tab.kind === "sftp" ? "SFTP" : "终端",
        icon: tab.icon,
        keywords: "duplicate copy new tab 双击 复制标签 新建终端 同一主机",
        run: () => void handleDuplicateTab(tab),
      });
      if (tab.kind !== "sftp" && tab.kind !== "browser") {
        items.push({
          id: `workspace:close:${tab.id}`,
          label: `关闭终端标签：${tab.title}`,
          hint: "终端",
          icon: "close",
          keywords: "close terminal tab",
          run: () => handleCloseTab(tab),
        });
      }
    }
    for (const path of openRemoteFilePaths) {
      const name = path.replace(/\/+$/, "").split("/").pop() || path;
      items.push({
        id: `file:${path}`,
        label: `切换文件：${name}`,
        hint: "文件编辑器",
        icon: "fileCode",
        keywords: `${path} editor remote file`,
        run: () => {
          setActiveRemoteFilePath(path);
          showTerminalSurface();
        },
      });
    }
    for (const profile of profiles) {
      items.push({ id: `editor:remote:${profile.id}`, label: `打开远程编辑器：${profile.name}`, hint: "SSH/SFTP", icon: "fileCode", keywords: `${connectionSearchKeywords(profile)} editor remote 文本`, run: () => void openTextEditor({ kind: "sftp", profileId: profile.id }, undefined, true) });
      items.push({
        id: `conn:sftp:${profile.id}`,
        label: `打开 SFTP：${profile.name}`,
        hint: "SSH 配置",
        icon: "folder",
        keywords: `${connectionSearchKeywords(profile)} sftp files`,
        run: () => handleOpenSftpForProfile(profile),
      });
      items.push({
        id: `conn:favorite:${profile.id}`,
        label: `${profile.favorite ? "取消收藏" : "收藏"} SSH：${profile.name}`,
        hint: "SSH 配置",
        icon: "star",
        keywords: `${connectionSearchKeywords(profile)} favorite 收藏`,
        run: () => void handleToggleFavorite(profile.id),
      });
    }
    for (const profile of s3Profiles.profiles) {
      items.push({
        id: `s3:${profile.id}`,
        label: `打开 S3：${profile.name}`,
        hint: `${profile.host}:${profile.port}`,
        icon: "bucket",
        keywords: `${connectionSearchKeywords(profile)} object storage`,
        run: () => { setActiveActivity("s3"); openS3Profile(profile); },
      });
      items.push({
        id: `s3:edit:${profile.id}`,
        label: `编辑 S3 配置：${profile.name}`,
        hint: "S3 配置",
        icon: "edit",
        keywords: `${connectionSearchKeywords(profile)} edit`,
        run: () => setS3EditorState({ mode: "edit", profile }),
      });
      items.push({
        id: `s3:favorite:${profile.id}`,
        label: `${profile.favorite ? "取消收藏" : "收藏"} S3：${profile.name}`,
        hint: "S3 配置",
        icon: "star",
        keywords: `${connectionSearchKeywords(profile)} favorite 收藏`,
        run: () => void s3Profiles.toggleFavorite(profile.id),
      });
    }
    const shortcutByAction: Record<string, ShortcutId> = {
      "act:new-local": "newLocalTerminal", "act:new-ssh": "newConnection",
      "act:connections": "showConnections", "act:terminal-surface": "focusTerminal",
      "act:focus-active-terminal": "focusTerminal", "act:assistant": "toggleAssistant",
      "act:sidebar": "toggleSidebar", "act:zen": "toggleZenMode",
      "act:settings-appearance": "openSettings", "act:split-h": "splitHorizontal",
      "act:split-v": "splitVertical", "act:terminal-fullscreen": "toggleTerminalFullscreen",
      "act:close-session": "closePane",
    };
    return items.map((item) => shortcutByAction[item.id]
      ? { ...item, hint: formatShortcut(getShortcutBinding(shortcutByAction[item.id])) }
      : item);
  }

  if (windowsMain && !appLock.status) {
    return <div className="startup-screen" role="status">
      {appLock.readFailed ? <>
        无法读取应用锁状态
        <Button onClick={appLock.retryRead}>重试</Button>
      </> : <>
        <span className="startup-spinner" aria-hidden="true" />
        正在启动 Duo SSH…
      </>}
    </div>;
  }

  return (
    <div
      className={`app-root${isMacOS && (zenMode || terminalFullscreenPaneId) ? " app-root--mac-chrome-hidden" : ""}`}
      onContextMenu={handleContextMenu}
    >
      {closeDialog}
      <AppLayout
        viewKey={activeActivity}
        sidebarVisible={!sidebarCollapsed}
        sidebar={zenMode || terminalFullscreenPaneId ? null : sidebarContent}
        sidebarWidth={sidebarWidth}
        onSidebarWidthChange={setSidebarWidth}
        onSidebarCollapse={() => setSidebarCollapsed(true)}
        rightPanel={zenMode || terminalFullscreenPaneId ? null : rightPanelContent}
        panelPosition={rightPanel === "assistant" ? assistantDock.position : "right"}
        panelExpanded={rightPanel === "assistant" && assistantDock.expanded}
        panelWidthLimit={rightPanel === "assistant" ? undefined : 640}
        rightPanelWidth={rightPanel === "assistant" ? assistantDock.width : rightPanelWidth}
        onRightPanelWidthChange={rightPanel === "assistant" ? assistantDock.setWidth : setRightPanelWidth}
        panelHeight={assistantDock.height}
        onPanelHeightChange={assistantDock.setHeight}
        titleBar={zenMode || terminalFullscreenPaneId ? null : (
          <div className={`titlebar is-glass-chrome${isTauri() && isEditorActive && activeActivity === "sessions" ? " titlebar--editor" : ""}${isMacOS ? " titlebar--mac" : " titlebar--sidebar-aligned"}`} data-tauri-drag-region>
            {isMacOS ? null : (
              <div className="titlebar__leading" data-tauri-drag-region>
                <img alt="" className="titlebar__app-icon" data-tauri-drag-region src="/icon.png" />
              </div>
            )}
            {isS3 || isConnections || isArtifactory || isTools || isApi ? null : (
              <div className="titlebar__workspace">
                <WorkspaceTabStrip
                  tabs={workspaceTabs}
                  onRegroup={syncTabOrder}
                  onSelect={handleSelectTab}
                  onDuplicate={(tab) => void handleDuplicateTab(tab)}
                  onRename={handleRenameTab}
                  onClose={handleCloseTab}
                  onCloseMany={(tabs) => void handleCloseTabs(tabs)}
                  onDetach={(tab) => void handleDetachTab(tab)}
                  onReorder={(draggedId, targetId, side) =>
                    reorderTab(
                      draggedId,
                      targetId,
                      workspaceTabs.map((tab) => tab.id),
                      side,
                    )
                  }
                />
              </div>
            )}
            <div className="titlebar__drag" data-tauri-drag-region />
            {isTauri() && isEditorActive && activeActivity === "sessions" ? <div className="titlebar__editor-center" ref={setEditorTitlebarHost} /> : null}
            {!isS3 && !isConnections && !isArtifactory && !isDatabase && !isTools && !isApi ? (
              <>
                <button
                  className="tab-action titlebar__new-terminal"
                  onClick={handleStartLocalSession}
                  title="新建本地终端"
                  aria-label="新建本地终端"
                  type="button"
                >
                  <Icon name="plus" height="16" width="16" />
                </button>
                <button className="tab-action titlebar__new-editor" title="新建文本编辑器" aria-label="新建文本编辑器" type="button" onClick={() => void openTextEditor()}><Icon name="editor" height="16" width="16" /></button>
                {activeSession && !isBrowserActive && !isEditorActive ? (
                  <div className="tab-actions">
                    <TerminalSessionMenu
                      session={activeSession}
                      onReconnect={handleReconnectActiveSession}
                      onCancelReconnect={() => cancelReconnect(activeSession.id)}
                      onOpenHostTools={canForward ? () => toggleRightPanel("hosttools") : undefined}
                      onOpenPortForward={canForward ? handleOpenPortForward : undefined}
                    />
                    <button
                      className="tab-action"
                      disabled={!activeCanSplit}
                      onClick={() => void handleSplit("h")}
                      title={`左右分屏（同一主机）（${formatShortcut(getShortcutBinding("splitHorizontal"))}）`}
                      aria-label="左右分屏"
                      type="button"
                    >
                      <Icon name="splitH" height="15" width="15" />
                    </button>
                    <button
                      className="tab-action"
                      disabled={!activeCanSplit}
                      onClick={() => void handleSplit("v")}
                      title={`上下分屏（同一主机）（${formatShortcut(getShortcutBinding("splitVertical"))}）`}
                      aria-label="上下分屏"
                      type="button"
                    >
                      <Icon name="splitV" height="15" width="15" />
                    </button>
                    <button
                      aria-label={terminalFullscreenPaneId ? "恢复终端视图" : "终端全屏"}
                      className="tab-action"
                      onClick={toggleTerminalFullscreen}
                      title={`${terminalFullscreenPaneId ? "恢复终端视图" : "终端全屏"}（${formatShortcut(getShortcutBinding("toggleTerminalFullscreen"))}）`}
                      type="button"
                    >
                      <Icon name={terminalFullscreenPaneId ? "restore" : "maximize"} height="15" width="15" />
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}
            {appLock.status?.settings.enabled ? (
              <button
                aria-label="锁定应用"
                className="titlebar__lock"
                onClick={() => void appLock.lock()}
                title={`立即锁定（${formatShortcut(getShortcutBinding("lockApp"))}）`}
                type="button"
              >
                <Icon height="16" name="lock" width="16" />
              </button>
            ) : null}
            {/* macOS shows the native traffic-light controls, so we only render
                our own minimize/maximize/close buttons on Windows and Linux. */}
            {isMacOS ? null : <WindowControls />}
          </div>
        )}
        activityBar={
          zenMode || terminalFullscreenPaneId ? null : (
            <ActivityBar
              activeActivity={activeActivity}
              visibleNavigationIcons={navigationIcons}
              onSelectActivity={handleSelectActivity}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              sidebarContext={sidebarContext}
              activeNavigation={sidebarContext === "editor" ? "editor" : sidebarContext === null ? "browser" : activeActivity}
              rightPanel={rightPanel}
              onToggleRightPanel={toggleRightPanel}
              onNewLocalTerminal={handleStartLocalSession}
              onOpenBrowser={handleOpenBrowser}
              onOpenEditor={() => { void handleOpenEditorEntry(); }}
              onOpenSettings={() => openSettings()}
            />
          )
        }
        main={<>{apiVisited ? <div hidden={!isApi || !!appLock.status?.locked} style={{height:"100%",width:"100%",minWidth:0,overflow:"auto"}}><ApiWorkspace sidebarVisible={!sidebarCollapsed} active={isApi && !appLock.status?.locked} /></div> : null}{mainSurface}{databaseHandoffError?<p className="database-error" role="alert">{databaseHandoffError}</p>:null}{databaseVisited ? <DatabaseWorkspace onSidebarCollapse={() => setSidebarCollapsed(true)} sidebarVisible={!sidebarCollapsed} ref={captureDatabaseWorkspace} onTabsChange={receiveDatabaseTabs} active={isDatabase && !appLock.status?.locked} layoutScope={windowLabel} /> : null}{toolsVisited ? (
          <ToolsWorkspace sidebarVisible={!sidebarCollapsed} active={isTools && !appLock.status?.locked} selected={toolId} onSelect={setToolId} />
        ) : null}{editorTabs.map((tab) => {
          const visible = tab.id === activeEditorId && !isConnections && !isS3 && !isArtifactory && !isDatabase && !isTools && !isApi && !appLock.status?.locked;
          return <div className="editor-workspace-tab" key={tab.id} hidden={!visible}>
            <EditorWorkbench nativeChrome={isTauri()} titlebarContainer={editorTitlebarHost} sidebarVisible={!sidebarCollapsed} onSidebarVisibleChange={(shown) => setSidebarCollapsed(!shown)} key={tab.workspace.id} onDetach={() => { const item = workspaceTabs.find((item) => item.id === tab.id); if (item) void handleDetachTab(item); }} handoffPending={editorHandoffPending && !!tab.restore} onReady={(ready) => { if (initialState.editorHandoffId) void acknowledgeEditorHandoff(tab.id, ready); }} restore={tab.restore} onStateChange={(state) => rememberEditorState(tab.id, tab.workspace.id, state)} onPreferencesChange={(patch) => { if (patch.tabSize !== undefined) editorSettings.setTabSize(patch.tabSize); if (patch.wordWrap !== undefined) editorSettings.setWordWrap(patch.wordWrap === "on"); if (patch.renderWhitespace !== undefined) editorSettings.setRenderWhitespace(patch.renderWhitespace); }} onCommandPalette={() => setIsPaletteOpen(true)} workspace={tab.workspace} title={tab.title} options={editorSettings.options} locked={appLock.status?.locked ?? true} active={visible}
              ref={(handle) => { if (handle) editorHandles.current.set(tab.id, handle); else editorHandles.current.delete(tab.id); }}
              onSetRoot={(path) => { void setEditorRoot(tab.id, path); }}
              onOpenFolder={(path) => { if (path) void openTextEditor(tab.workspace.source, path, true, undefined, false, undefined, tab.id); else if (tab.workspace.source.kind === "local") void chooseTextEditor(true, tab.id); }} />
          </div>;
        })}{sftpTabSurfaces}{browserTabs.map((tab) => {
          const visible = isBrowserActive && tab.id === activeBrowserId && !isConnections && !isS3 && !isArtifactory && !isDatabase && !isTools && !isApi && !appLock.status?.locked;
          return <div className="browser-tab" hidden={!visible} key={tab.id}><BrowserWorkspace tab={tab} visible={visible} /></div>;
        })}</>}
      />
      {editorState ? (
        <ProfileEditor
          allTags={allTags}
          initialTags={editorState.initialTags}
          initialFolder={editorState.initialFolder}
          initialConnectionType={editorState.initialConnectionType}
          mode={editorState.mode}
          onClose={closeEditor}
          onSubmit={handleSubmitProfile}
          profile={editorState.profile}
          onCreateJumpServer={(folder) => { setJumpServerEditor({ profile: null, initialFolder: folder }); closeEditor(); }}
          onCreateRdp={(folder) => { setRdpEditor({ profile: null, initialTags: editorState.initialTags, initialFolder: folder }); closeEditor(); }}
          onCreateSmb={(folder) => { setSmbEditor({ profile: null, initialTags: editorState.initialTags, initialFolder: folder }); closeEditor(); }}
        />
      ) : null}
      {jumpServerEditor ? <JumpServerProfileEditor profile={jumpServerEditor.profile}
        clone={jumpServerEditor.clone} initialFolder={jumpServerEditor.initialFolder}
        onClose={() => setJumpServerEditor(null)} onSaved={async (profile) => {
          await jumpservers.reload(); setJumpServerEditor(null); setJumpServerOpen(profile.id); setActiveActivity("connections");
        }} /> : null}
      {jumpServerDelete ? <JumpServerDeleteDialog profile={jumpServerDelete} onClose={() => setJumpServerDelete(null)}
        onDelete={async () => {
          await deleteJumpServerProfile(jumpServerDelete.id); await jumpservers.reload();
          if (jumpServerOpen === jumpServerDelete.id) setJumpServerOpen(null);
          setJumpServerDelete(null);
        }} /> : null}
      {rdpEditor ? <RdpProfileEditor profile={rdpEditor.profile} initialTags={rdpEditor.initialTags}
        clone={rdpEditor.clone} initialFolder={rdpEditor.initialFolder}
        allTags={[...new Set([...allTags, ...rdp.profiles.flatMap((p) => p.tags)])]} engine={rdp.engine}
        onClose={() => setRdpEditor(null)} onSaved={rdp.reload} /> : null}
      {smbEditor ? <SmbProfileEditor profile={smbEditor.profile} clone={smbEditor.clone} initialTags={smbEditor.initialTags}
        initialFolder={smbEditor.initialFolder} allTags={allTags} onClose={() => setSmbEditor(null)} onSaved={reloadSmb} /> : null}
      {smbDeleteTarget ? <SmbDeleteDialog profile={smbDeleteTarget} onClose={() => setSmbDeleteTarget(null)}
        onDelete={async () => { await deleteSmbProfile(smbDeleteTarget.id); await reloadSmb(); setSmbDeleteTarget(null); }} /> : null}
      {rdpConnectTarget ? <RdpConnectDialog profile={rdpConnectTarget} onClose={() => setRdpConnectTarget(null)} onConnect={(password) => connectRdp(rdpConnectTarget, password)} /> : null}
      {rdpDeleteTarget ? <RdpDeleteDialog profile={rdpDeleteTarget} onClose={() => setRdpDeleteTarget(null)}
        onDelete={async () => { await deleteRdpProfile(rdpDeleteTarget.id); await rdp.reload(); setRdpDeleteTarget(null); }} /> : null}
      {s3EditorState ? (
        <S3ProfileEditor
          mode={s3EditorState.mode}
          onClose={() => setS3EditorState(null)}
          onSubmit={handleSubmitS3Profile}
          profile={s3EditorState.profile}
        />
      ) : null}
      {sshProfileDeleteTarget ? (
        <DeleteSshProfileDialog
          onClose={() => setSshProfileDeleteTarget(null)}
          onConfirm={() => confirmDeleteSshProfile(sshProfileDeleteTarget.id)}
          profile={sshProfileDeleteTarget}
        />
      ) : null}
      {s3ProfileDeleteTarget ? (
        <DeleteS3ProfileDialog
          onClose={() => setS3ProfileDeleteTarget(null)}
          onConfirm={() => confirmDeleteS3Profile(s3ProfileDeleteTarget)}
          profile={s3ProfileDeleteTarget}
        />
      ) : null}
      {forwardTarget ? (
        <PortForwardDialog
          defaultRemoteHost={forwardTarget.profile.host}
          onClose={() => setForwardTarget(null)}
          profileId={forwardTarget.profile.id}
          sessionId={forwardTarget.sessionId}
        />
      ) : null}
      {isSettingsOpen ? (
        <SettingsDialog
          recentConnectionsLimit={recentConnectionsLimit}
          onRecentConnectionsLimitChange={setRecentConnectionsLimit}
          commandCompletion={commandCompletion}
          onCommandCompletionChange={setCommandCompletion}
          commandNotifications={commandNotifications}
          onCommandNotificationsChange={setCommandNotifications}
          commandHistoryLimit={commandHistoryLimit}
          onCommandHistoryLimitChange={setCommandHistoryLimit}
          aiConfig={aiConfig}
          assistantDock={assistantDock}
          appLockStatus={appLock.status}
          editorSettings={editorSettings}
          initialCategory={settingsCategory}
          copyOnSelect={copyOnSelect}
          fontFamily={fontFamily}
          fontSize={fontSize}
          letterSpacing={letterSpacing}
          lineHeight={lineHeight}
          gpuAcceleration={gpuAcceleration}
          onClose={() => setIsSettingsOpen(false)}
          onAppLockSettingsChange={appLock.updateSettings}
          onCopyOnSelectChange={setCopyOnSelect}
          onFontFamilyChange={setFontFamily}
          onFontSizeChange={setFontSize}
          onLetterSpacingChange={setLetterSpacing}
          onLineHeightChange={setLineHeight}
          onLineHeightStep={stepLineHeight}
          onResetLetterSpacing={resetLetterSpacing}
          onResetLineHeight={resetLineHeight}
          onGpuAccelerationChange={setGpuAcceleration}
          navigationIcons={navigationIcons}
          onNavigationIconsChange={setNavigationIcons}
          onS3DownloadConcurrencyChange={setS3DownloadConcurrency}
          onS3UploadConcurrencyChange={setS3UploadConcurrency}
          onProfilesImported={async () => {
            await Promise.all([reloadProfiles(), s3Profiles.reloadProfiles()]);
          }}
          onResetFontSize={resetFontSize}
          onRightClickChange={setRightClick}
          terminalBgImage={terminalBgImage}
          terminalBgDataUrl={terminalBgDataUrl}
          terminalBackgroundError={terminalBackgroundError}
          onTerminalBgImageChange={setTerminalBgImage}
          terminalBgOpacity={terminalBgOpacity}
          onTerminalBgOpacityChange={setTerminalBgOpacity}
          terminalBgGlassEnabled={terminalBgGlassEnabled}
          onTerminalBgGlassEnabledChange={setTerminalBgGlassEnabled}
          terminalBgGlassBlur={terminalBgGlassBlur}
          onTerminalBgGlassBlurChange={setTerminalBgGlassBlur}
          terminalWorkspaceRightInset={terminalWorkspaceRightInset}
          onTerminalWorkspaceRightInsetChange={setTerminalWorkspaceRightInset}
          terminalWorkspaceBottomInset={terminalWorkspaceBottomInset}
          onTerminalWorkspaceBottomInsetChange={setTerminalWorkspaceBottomInset}
          onThemeChange={setThemeMode}
          appPalettePreset={palettePreset}
          onAppPalettePresetChange={setPalettePreset}
          appPaletteColor={paletteColor}
          onAppPaletteColorChange={setPaletteColor}
          rightClick={rightClick}
          s3DownloadConcurrency={s3DownloadConcurrency}
          s3UploadConcurrency={s3UploadConcurrency}
          themeMode={themeMode}
        />
      ) : null}
      {isAiConfigOpen ? (
        <AiConfigModal aiConfig={aiConfig} assistantDock={assistantDock} onClose={() => setIsAiConfigOpen(false)} />
      ) : null}
      {startupUpdate ? (
        <UpdateNotification update={startupUpdate} onDismiss={dismissStartupUpdate} />
      ) : null}
      <AppLockScreen locked={appLock.status?.locked ?? false} onUnlock={appLock.unlock} />
      {isPaletteOpen ? (
        <CommandPalette items={buildPaletteItems()} onClose={() => setIsPaletteOpen(false)} searchRemote={isDatabase?searchDatabasePalette:undefined} />
      ) : null}
      {hostKeyChanges.length > 0 ? <HostKeyChangedDialog
        key={`${hostKeyChanges[0].host}:${hostKeyChanges[0].port}:${hostKeyChanges[0].presentedFingerprint}`}
        event={hostKeyChanges[0]}
        onClose={() => setHostKeyChanges((current) => current.slice(1))}
      /> : null}
      {hostKeyPrompts.length > 0 ? (
        <HostKeyPrompt
          prompt={hostKeyPrompts[0]}
          onAccept={() => resolveHostKeyPrompt(hostKeyPrompts[0].promptId, true)}
          onReject={() => resolveHostKeyPrompt(hostKeyPrompts[0].promptId, false)}
        />
      ) : null}
      {sshAuthPrompts.length > 0 ? (
        <SshAuthPrompt
          key={sshAuthPrompts[0].promptId}
          prompt={sshAuthPrompts[0]}
          onCancel={() => resolveSshAuthPrompt(sshAuthPrompts[0].promptId, null)}
          onSubmit={(responses) => resolveSshAuthPrompt(sshAuthPrompts[0].promptId, responses)}
        />
      ) : null}
      {zenMode ? (
        <button
          className="zen-exit is-glass-overlay"
          onClick={() => setZenMode(false)}
          title={`退出禅模式（${formatShortcut(getShortcutBinding("exitFocusMode"))}）`}
          type="button"
        >
          <Icon name="panelRight" height="15" width="15" />
          <span>退出禅模式</span>
        </button>
      ) : null}
      {terminalFullscreenPaneId ? (
        <button
          className="terminal-focus-exit is-glass-overlay"
          onClick={() => setTerminalFullscreenPaneId(null)}
          title={`恢复终端视图（${formatShortcut(getShortcutBinding("toggleTerminalFullscreen"))}）`}
          type="button"
        >
          <Icon name="restore" height="15" width="15" />
          <span>恢复终端视图</span>
        </button>
      ) : null}
      <ToastHost />
      <AgentAttentionNotices requestIds={agentAttention.requestIds} notices={agentAttention.notices} onOpen={target => void agentAttention.onOpen(target)} />
      {commandNotifications && appLock.status?.locked === false ? (
        <CommandCompletionNotices ref={commandCompletionNoticesRef} onOpen={openCompletedCommand} />
      ) : null}
      {!appLock.status?.locked ? (
        <TerminalTransferNotice transfers={terminalTransfers} onCancel={cancelTerminalTransfer} />
      ) : null}
      {!appLock.status?.locked && terminalConflicts[0] ? (
        <TerminalTransferConflictDialog
          conflict={terminalConflicts[0]}
          key={`${terminalConflicts[0].sessionId}:${terminalConflicts[0].detectionId}:${terminalConflicts[0].fileIndex}`}
          onResolve={resolveTerminalConflict}
        />
      ) : null}
    </div>
  );
}

// Give WebView2 a paint opportunity. Hidden views may suspend animation frames.
function afterFirstFrame(show: () => void) {
  function cancel() {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timeout);
  }
  function reveal() {
    cancel();
    show();
  }
  let frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(reveal);
  });
  const timeout = window.setTimeout(reveal, 150);
  return cancel;
}

function App() {
  useWindowMaterial();
  return getCurrentWindow().label.startsWith("browser-ui-") ? <BrowserWindow /> : <WorkspaceApp />;
}

function WorkspaceApp() {
  const [isCheckingWindow, setIsCheckingWindow] = useState(() => getCurrentWindow().label.startsWith("detached-"));
  const [detachedWorkspace, setDetachedWorkspace] = useState<DetachedWorkspace | null>(null);

  useEffect(() => {
    let mounted = true;
    const label = getCurrentWindow().label;
    if (!label.startsWith("detached-")) return;
    void getDetachedWorkspace(label)
      .then(async (workspace) => {
        if (workspace) importCommandOutputs(await takeTerminalCommandOutputs());
        return workspace;
      })
      .then((workspace) => {
        if (mounted) setDetachedWorkspace(workspace);
      })
      .catch(() => {
        if (mounted) setDetachedWorkspace(null);
      })
      .finally(() => {
        if (mounted) setIsCheckingWindow(false);
      });
    return () => { mounted = false; };
  }, []);

  if (isCheckingWindow) {
    return <div className="detached-unavailable">正在打开独立窗口…</div>;
  }
  if (getCurrentWindow().label.startsWith("detached-") && !detachedWorkspace) return <div className="detached-unavailable">独立窗口已不可用。</div>;
  return <MainApp initialWorkspace={detachedWorkspace ?? undefined} />;
}

export default App;
