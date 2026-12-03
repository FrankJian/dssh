import { FileTransferProgress } from "./FileTransferProgress";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { createPortal } from "react-dom";
import { ErrorDetails } from "../ui/ErrorDetails";
import { fileFailure, isFileCancellation, type FileFailure } from "./fileFailure";
import { validFileName as validDirectoryName } from "./fileNames";
import {
  createSftpOperationId,
  onSftpTransferProgress,
  sftpDownload,
  sftpDownloadTree,
  sftpCancelOperation,
  sftpCopyRemote,
  sftpCreateDir,
  sftpHome,
  sftpRename,
  sftpLocalRename,
  sftpLocalDelete,
  sftpDeleteRecursive,
  sftpCreateFile,
  sftpLocalCreateFile,
  sftpList,
  sftpLocalCreateDir,
  sftpLocalHome,
  sftpLocalList,
  sftpLocalRoots,
  sftpUpload,
  sftpUploadDir,
  type LocalFileEntry,
  type LocalRoot,
  type SftpEntry,
} from "../services/sftpService";
import { isWindows } from "../platform";
import {
  addressText,
  fileNameKey,
  isLocalRoot,
  isRemoteRoot,
  joinLocal,
  joinLocalChild,
  joinRemote,
  localAddressNeedsHome,
  localParent,
  navigationInputAfterFailure,
  remoteParent,
  resolveLocalAddress,
  resolveRemoteAddress,
} from "./browserPaths";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { SftpDialog } from "./SftpDialog";
import { topLevelSelection, type FileSearchScope } from "./recursiveSearch";
import { useRecursiveFileSearch } from "./useRecursiveFileSearch";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { nativeUploadEntries } from "./nativeFileDrop";
import { useFilePaneDrag } from "./useFilePaneDrag";
import { FilePane } from "./FilePane";
import { isEditorImage } from "../editor/fileTypes";
import { RemoteFileEditor } from "./RemoteFileEditor";
import { LocalFileTree } from "./LocalFileTree";
import { RemoteFileTree } from "./RemoteFileTree";
import type { EditorOptions } from "../settings/settings";
import {
  visibleEntries,
  rangeSelection,
  visitDirectory,
  type BrowserSide,
  type SortKey,
  type DirectoryHistory,
} from "./fileBrowserModel";

interface FileBrowserProps {
  /** Suppress the native WebView menu when no SFTP context actions exist. */
  disableContextMenu?: boolean;
  profileId: string | null;
  active?: boolean;
  singleRemote?: boolean;
  remoteName?: string;
  remoteEndpoint?: string;
  editorOptions: EditorOptions;
  /** Directories restored when an attached workspace tab is mounted again. */
  initialRemotePath?: string;
  initialLocalPath?: string;
  tabId?: string;
  onTabPathsChange?: (
    tabId: string,
    paths: { remotePath?: string; localPath?: string },
  ) => void;
  /** Enter the given remote directory in the active terminal (`cd <dir>`). */
  onOpenInTerminal?: (dir: string) => void;
  onOpenSshTerminal?: () => void;
  onOpenEditor?: (source: "local" | "remote", path: string, directory: boolean, rootPath?: string) => void;
}

type TransferDirection = "download" | "upload" | "copy";
const RECENT_DOWNLOAD_LIMIT = 50;

interface QueuedDownload {
  id: string;
  profileId: string;
  entries: PaneEntry[];
  destination: string;
}

interface TransferState {
  direction: TransferDirection;
  name: string;
  transferred: number;
  total: number | null;
  completedFiles: number;
  totalFiles: number | null;
}

interface TransferSummary {
  cancelled: boolean;
  completed: number;
  failed: number;
  total: number;
  completedFiles: number;
  totalFiles: number | null;
}

interface PaneEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  modified: number | null;
}


function selectionAfterClick(
  entries: PaneEntry[],
  selected: Set<string>,
  anchor: string | null,
  path: string,
  event: Pick<ReactMouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
): Set<string> {
  if (event.shiftKey && anchor) {
    return new Set(rangeSelection(entries, anchor, path));
  }
  if (event.metaKey || event.ctrlKey) {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  }
  return new Set([path]);
}

/** Count concrete files before starting a transfer. Directories are expanded
 * with the same listing APIs used by the browser; empty directories count as
 * zero because no file payload is transferred for them. */
async function countFiles(
  entries: PaneEntry[],
  listDirectory: (path: string) => Promise<PaneEntry[]>,
): Promise<number[]> {
  const counts: number[] = [];
  for (const entry of entries) {
    let files = 0;
    const pending = [entry];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (current.isDir && !current.isSymlink) {
        pending.push(...(await listDirectory(current.path)));
      } else {
        files += 1;
      }
    }
    counts.push(files);
  }
  return counts;
}

/** WinSCP-style two-pane SFTP workspace. Remote operations remain inside the
 * verified Rust SFTP client; local paths are only listed after user navigation. */
export function FileBrowser({
  disableContextMenu = false,
  editorOptions,
  initialLocalPath,
  initialRemotePath,
  onOpenInTerminal,
  onOpenSshTerminal,
  onOpenEditor,
  onTabPathsChange,
  profileId,
  singleRemote = false,
  active = true,
  remoteName,
  remoteEndpoint,
  tabId,
}: FileBrowserProps) {
  // Capture only the mount-time values. Successful navigation updates the tab
  // model, but must not retrigger these initialization effects while mounted.
  const browserRef = useRef<HTMLElement>(null);
  const [sort, setSort] = useState<
    Record<BrowserSide, { key: SortKey; descending: boolean }>
  >({
    remote: { key: "name", descending: false },
    local: { key: "name", descending: false },
  });
  const [showHidden, setShowHidden] = useState(false);
  const [history, setHistory] = useState<Record<BrowserSide, DirectoryHistory>>(
    { remote: { paths: [], index: -1 }, local: { paths: [], index: -1 } },
  );
  const requests = useRef({ remote: 0, local: 0 });
  const [action, setAction] = useState<{
    side: BrowserSide;
    kind: "file" | "rename" | "delete";
    entries: PaneEntry[];
  } | null>(null);
  const [actionName, setActionName] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionErrorMessage] = useState<string | null>(null);
  const [actionErrorCode, setActionErrorCode] = useState<string | null>(null);
  const setActionError = useCallback((message: string | null) => { setActionErrorMessage(message); setActionErrorCode(null); }, []);
  const reportActionError = useCallback((reason: unknown, summary: string, code: string) => {
    const failure = fileFailure(reason, summary, code);
    setActionErrorMessage(failure.summary); setActionErrorCode(failure.code);
  }, []);
  const [editors, setEditors] = useState<
    Record<BrowserSide, { paths: string[]; active: string | null }>
  >({
    remote: { paths: [], active: null },
    local: { paths: [], active: null },
  });
  const [editorSide, setEditorSide] = useState<BrowserSide>("remote");
  const [editorVisible, setEditorVisible] = useState(false);
  const [fileList, setFileList] = useState<{ side: BrowserSide; path: string } | null>(null);
  const [conflict, setConflict] = useState<{
    allowOverwrite: boolean;
    names: string[];
    resolve: (choice: "overwrite" | "skip" | "cancel") => void;
  } | null>(null);
  const [queue, setQueue] = useState<
    {
      batchId: string;
      path: string;
      name: string;
      status: "waiting" | "running" | "done" | "failed" | "cancelled";
      error?: string;
      localPath?: string;
    }[]
  >([]);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [pendingDownloads, setPendingDownloads] = useState<QueuedDownload[]>([]);
  const [choosingDownloadDirectory, setChoosingDownloadDirectory] = useState(false);
  const initialPathsRef = useRef({
    remote: initialRemotePath,
  });
  const [remotePath, setRemotePath] = useState(initialRemotePath ?? "");
  const [remoteInput, setRemoteInput] = useState(initialRemotePath ?? "");
  const [remoteEntries, setRemoteEntries] = useState<SftpEntry[]>([]);
  const [rightRemote, setRightRemote] = useState(false);
  const rightDirectories = useRef({ local: initialLocalPath, remote: undefined as string | undefined });
  const rightFileSystem = rightRemote ? "remote" : "local";
  const isServerPane = (side: BrowserSide) => side === "remote" || rightRemote;
  const [localPath, setLocalPath] = useState(initialLocalPath ?? "");
  const [localInput, setLocalInput] = useState(initialLocalPath ?? "");
  const inputsRef = useRef({ remote: remoteInput, local: localInput });
  inputsRef.current = { remote: remoteInput, local: localInput };
  const [localEntries, setLocalEntries] = useState<LocalFileEntry[]>([]);
  const [localRoots, setLocalRoots] = useState<LocalRoot[]>([]);
  const [selectedRemotePaths, setSelectedRemotePaths] = useState<Set<string>>(
    new Set(),
  );
  const [selectedLocalPaths, setSelectedLocalPaths] = useState<Set<string>>(
    new Set(),
  );
  const [searchOptions, setSearchOptions] = useState<Record<BrowserSide, { scope: FileSearchScope; depth: number }>>({
    remote: { scope: "directory", depth: 3 },
    local: { scope: "directory", depth: 3 },
  });
  const [remoteSearch, setRemoteSearch] = useState("");
  const [localSearch, setLocalSearch] = useState("");
  const [createDirectorySide, setCreateDirectorySide] = useState<
    "remote" | "local" | null
  >(null);
  const [directoryName, setDirectoryName] = useState("");
  const [isCreatingDirectory, setIsCreatingDirectory] = useState(false);
  const [remoteAnchor, setRemoteAnchor] = useState<string | null>(null);
  const [localAnchor, setLocalAnchor] = useState<string | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [error, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const directoryErrorSide = useRef<BrowserSide | null>(null);
  const setError = useCallback((message: string | null) => { directoryErrorSide.current = null; setErrorMessage(message); setErrorCode(null); }, []);
  const clearDirectoryError = useCallback((side: BrowserSide) => { if (directoryErrorSide.current === side) setError(null); }, [setError]);
  const showFileFailure = useCallback((failure: FileFailure, side: BrowserSide | null = null) => {
    directoryErrorSide.current = side;
    setErrorMessage(failure.summary); setErrorCode(failure.code);
  }, []);
  const reportDirectoryError = useCallback((reason: unknown, summary: string, code: string, side: BrowserSide) => {
    showFileFailure(fileFailure(reason, summary, code), side);
  }, [showFileFailure]);
  const reportFileError = useCallback((reason: unknown, summary: string, code: string) => {
    showFileFailure(fileFailure(reason, summary, code));
  }, [showFileFailure]);
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const [transferSummary, setTransferSummary] =
    useState<TransferSummary | null>(null);
  const [isTransferring, setIsTransferring] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const operationIdRef = useRef<string | null>(null);
  const cancelRequestedRef = useRef(false);
  const fileProgressRef = useRef({
    completedByOperation: new Map<string, number>(),
    completedPaths: new Set<string>(),
  });

  function completedFileCount() {
    let total = 0;
    for (const count of fileProgressRef.current.completedByOperation.values())
      total += count;
    return total;
  }

  function recordCompletedFile(operationId: string, path: string) {
    const key = `${operationId}\u0000${path}`;
    if (fileProgressRef.current.completedPaths.has(key))
      return completedFileCount();
    fileProgressRef.current.completedPaths.add(key);
    fileProgressRef.current.completedByOperation.set(
      operationId,
      (fileProgressRef.current.completedByOperation.get(operationId) ?? 0) + 1,
    );
    return completedFileCount();
  }

  function completeOperationFiles(operationId: string, fileCount: number) {
    const current =
      fileProgressRef.current.completedByOperation.get(operationId) ?? 0;
    if (fileCount > current)
      fileProgressRef.current.completedByOperation.set(operationId, fileCount);
    return completedFileCount();
  }

  const loadRemote = useCallback(
    async (path: string, historyIndex?: number) => {
      if (!profileId) return;
      const request = ++requests.current.remote;
      const inputAtRequest = inputsRef.current.remote;
      setLoadingRemote(true);
      clearDirectoryError("remote");
      try {
        const listing = await sftpList(profileId, path);
        if (request !== requests.current.remote) return;
        setHistory((current) => ({
          ...current,
          remote:
            historyIndex === undefined
              ? visitDirectory(current.remote, listing.path)
              : { ...current.remote, index: historyIndex },
        }));
        setRemotePath(listing.path);
        setRemoteInput((current) =>
          current === inputAtRequest ? listing.path : current,
        );
        setRemoteEntries(listing.entries);
        setSelectedRemotePaths(new Set());
        setRemoteAnchor(null);
        setRemoteSearch("");
        if (tabId) onTabPathsChange?.(tabId, { remotePath: listing.path });
      } catch (reason) {
        if (request === requests.current.remote) {
          setRemoteInput((current) =>
            navigationInputAfterFailure(
              current,
              inputAtRequest,
              currentPaths.current.remote,
            ),
          );
          reportDirectoryError(reason, "读取服务器目录失败，请检查路径、权限和连接后重试。", "file_directory_read_failed", "remote");
        }
      } finally {
        if (request === requests.current.remote) setLoadingRemote(false);
      }
    },
    [clearDirectoryError, onTabPathsChange, profileId, reportDirectoryError, tabId],
  );

  const loadLocal = useCallback(
    async (path: string, historyIndex?: number) => {
      const request = ++requests.current.local;
      const inputAtRequest = inputsRef.current.local;
      setLoadingLocal(true);
      clearDirectoryError("local");
      try {
        const listing = rightRemote && profileId
          ? await sftpList(profileId, path)
          : await sftpLocalList(path);
        if (request !== requests.current.local) return;
        setHistory((current) => ({
          ...current,
          local:
            historyIndex === undefined
              ? visitDirectory(current.local, listing.path)
              : { ...current.local, index: historyIndex },
        }));
        setLocalPath(listing.path);
        setLocalInput((current) =>
          current === inputAtRequest ? listing.path : current,
        );
        setLocalEntries(listing.entries);
        setSelectedLocalPaths(new Set());
        setLocalAnchor(null);
        setLocalSearch("");
        rightDirectories.current[rightFileSystem] = listing.path;
        if (tabId && !rightRemote) onTabPathsChange?.(tabId, { localPath: listing.path });
      } catch (reason) {
        if (request === requests.current.local) {
          setLocalInput((current) =>
            navigationInputAfterFailure(
              current,
              inputAtRequest,
              currentPaths.current.local,
            ),
          );
          reportDirectoryError(reason, "读取右侧目录失败，请检查路径和访问权限后重试。", "file_directory_read_failed", "local");
        }
      } finally {
        if (request === requests.current.local) setLoadingLocal(false);
      }
    },
    [clearDirectoryError, onTabPathsChange, profileId, reportDirectoryError, rightFileSystem, rightRemote, tabId],
  );

  useEffect(() => {
    let cancelled = false;
    if (!profileId) {
      setRemotePath("");
      setRemoteInput("");
      setRemoteEntries([]);
      return;
    }
    const restoredPath = initialPathsRef.current.remote;
    void (restoredPath ? Promise.resolve(restoredPath) : sftpHome(profileId))
      .then((path) => {
        if (!cancelled) void loadRemote(path);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setLoadingRemote(false);
          reportDirectoryError(reason,
            singleRemote
              ? "无法打开 JumpServer 资产的 SFTP，请确认资产和账号已授权原生 SFTP。"
              : "连接服务器文件系统失败，请检查连接后重试。",
            "file_home_read_failed",
            "remote",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadRemote, profileId, reportDirectoryError, singleRemote]);

  useEffect(() => {
    let cancelled = false;
    const restoredPath = rightDirectories.current[rightFileSystem];
    void Promise.all([
      restoredPath ?? (rightRemote && profileId ? sftpHome(profileId) : sftpLocalHome()),
      rightRemote ? [] : sftpLocalRoots(),
    ])
      .then(([home, roots]) => {
        if (cancelled) return;
        setLocalRoots(roots);
        void loadLocal(home);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setLoadingLocal(false);
          reportDirectoryError(reason, "读取右侧主目录失败，请检查连接或本机权限后重试。", "file_home_read_failed", "local");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadLocal, profileId, reportDirectoryError, rightFileSystem, rightRemote]);

  useEffect(() => {
    const unlisten = onSftpTransferProgress((progress) => {
      if (progress.operationId !== operationIdRef.current) return;
      const completedFiles = progress.done
        ? recordCompletedFile(progress.operationId, progress.path)
        : completedFileCount();
      setTransfer((current) =>
        current
          ? {
              ...current,
              name: progress.name,
              transferred: progress.transferred,
              total: progress.total,
              completedFiles,
            }
          : current,
      );
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const listRemoteSearch = useCallback(
    async (path: string) =>
      profileId ? (await sftpList(profileId, path)).entries : [],
    [profileId],
  );
  const listLocalSearch = useCallback(
    async (path: string) => rightRemote && profileId
      ? (await sftpList(profileId, path)).entries
      : (await sftpLocalList(path)).entries,
    [profileId, rightRemote],
  );
  const remoteResults = useRecursiveFileSearch({
    root: remotePath,
    rootEntries: remoteEntries,
    side: "remote",
    query: remoteSearch,
    showHidden,
    enabled: searchOptions.remote.scope !== "directory" && Boolean(profileId) && !loadingRemote,
    maxDepth: searchOptions.remote.scope === "depth" ? searchOptions.remote.depth : null,
    list: listRemoteSearch,
  });
  const localResults = useRecursiveFileSearch({
    root: localPath,
    rootEntries: localEntries,
    side: rightFileSystem,
    query: localSearch,
    showHidden,
    enabled: searchOptions.local.scope !== "directory" && !loadingLocal,
    maxDepth: searchOptions.local.scope === "depth" ? searchOptions.local.depth : null,
    list: listLocalSearch,
  });
  const remoteCandidates = remoteResults.active
    ? remoteResults.entries
    : remoteEntries;
  const localCandidates = localResults.active
    ? localResults.entries
    : localEntries;
  const visibleRemoteEntries = useMemo(
    () =>
      visibleEntries(
        remoteCandidates,
        remoteResults.active ? "" : remoteSearch,
        showHidden,
        sort.remote.key,
        sort.remote.descending,
      ),
    [
      remoteCandidates,
      remoteResults.active,
      remoteSearch,
      showHidden,
      sort.remote,
    ],
  );
  const visibleLocalEntries = useMemo(
    () =>
      visibleEntries(
        localCandidates,
        localResults.active ? "" : localSearch,
        showHidden,
        sort.local.key,
        sort.local.descending,
      ),
    [localCandidates, localResults.active, localSearch, showHidden, sort.local],
  );
  const selectedRemote = visibleRemoteEntries.filter((entry) =>
    selectedRemotePaths.has(entry.path),
  );
  const selectedLocal = visibleLocalEntries.filter((entry) =>
    selectedLocalPaths.has(entry.path),
  );

  // A filtered-out file must never be affected by a hidden selection.
  useEffect(() => {
    setSelectedRemotePaths(
      (current) =>
        new Set(
          [...current].filter((path) =>
            visibleRemoteEntries.some((entry) => entry.path === path),
          ),
        ),
    );
  }, [visibleRemoteEntries]);
  useEffect(() => {
    setSelectedLocalPaths(
      (current) =>
        new Set(
          [...current].filter((path) =>
            visibleLocalEntries.some((entry) => entry.path === path),
          ),
        ),
    );
  }, [visibleLocalEntries]);

  function selectRemote(
    entry: PaneEntry,
    event: Pick<ReactMouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
  ) {
    setSelectedRemotePaths((current) =>
      selectionAfterClick(
        visibleRemoteEntries,
        current,
        remoteAnchor,
        entry.path,
        event,
      ),
    );
    if (!event.shiftKey || !remoteAnchor) setRemoteAnchor(entry.path);
  }
  function selectLocal(
    entry: PaneEntry,
    event: Pick<ReactMouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
  ) {
    setSelectedLocalPaths((current) =>
      selectionAfterClick(
        visibleLocalEntries,
        current,
        localAnchor,
        entry.path,
        event,
      ),
    );
    if (!event.shiftKey || !localAnchor) setLocalAnchor(entry.path);
  }

  function beginAction(side: BrowserSide, kind: "file" | "rename" | "delete") {
    if (
      isTransferring ||
      loadingRemote ||
      loadingLocal ||
      actionBusy ||
      transferLock.current
    )
      return;
    const selected = side === "remote" ? selectedRemote : selectedLocal;
    const entries =
      kind === "delete" ? topLevelSelection(selected, isServerPane(side) ? "remote" : "local") : selected;
    if (kind !== "file" && !entries.length) return;
    if (
      kind !== "file" &&
      entries.some((entry) =>
        editors[side].paths.some(
          (path) =>
            path === entry.path ||
            path.startsWith(`${entry.path}/`) ||
            path.startsWith(`${entry.path}\\`),
        ),
      )
    ) {
      setError("请先保存并关闭所选项目中的编辑文件，再重命名或删除。");
      return;
    }
    setActionError(null);
    setActionName(kind === "rename" ? entries[0].name : "");
    setAction({ side, kind, entries });
  }

  async function applyAction() {
    if (!action || actionBusy) return;
    const { side, kind, entries } = action;
    const server = isServerPane(side);
    const name = actionName.trim();
    if (kind !== "delete" && !validDirectoryName(name)) {
      setActionError("请输入有效名称，不能包含路径分隔符。");
      return;
    }
    const currentPath = side === "remote" ? remotePath : localPath;
    const parent =
      kind === "rename"
        ? server
          ? remoteParent(entries[0].path)
          : localParent(entries[0].path)
        : currentPath;
    const existing =
      parent === currentPath
        ? side === "remote"
          ? remoteEntries
          : localEntries
        : [];
    if (
      kind !== "delete" &&
      existing.some(
        (entry) =>
          entry.name === name &&
          (kind !== "rename" || entry.path !== entries[0].path),
      )
    ) {
      setActionError("已存在同名项目，请使用其他名称。");
      return;
    }
    setActionBusy(true);
    setActionError(null);
    try {
      if (server && !profileId) throw new Error("请先连接服务器。");
      if (kind === "delete") {
        for (const entry of entries) {
          if (server)
            await sftpDeleteRecursive(profileId!, entry.path);
          else await sftpLocalDelete(entry.path);
          setAction((current) =>
            current
              ? {
                  ...current,
                  entries: current.entries.filter(
                    (item) => item.path !== entry.path,
                  ),
                }
              : current,
          );
        }
      } else if (kind === "rename") {
        if (server)
          await sftpRename(profileId!, entries[0].path, name);
        else await sftpLocalRename(entries[0].path, joinLocal(parent, name));
      } else {
        if (server) await sftpCreateFile(profileId!, parent, name);
        else await sftpLocalCreateFile(parent, name);
      }
      setAction(null);
    } catch (reason) {
      reportActionError(reason, "文件操作失败，请检查名称、访问权限和连接后重试。", "file_action_failed");
    } finally {
      await (side === "remote"
        ? loadRemote(currentPath)
        : loadLocal(currentPath));
      setActionBusy(false);
    }
  }

  function enterEntry(side: BrowserSide, entry: PaneEntry, contextRoot?: string) {
    if (entry.isDir) {
      void (side === "remote" ? loadRemote(entry.path) : loadLocal(entry.path));
      return;
    }
    if (onOpenEditor && !isEditorImage(entry.path)) {
      onOpenEditor(isServerPane(side) ? "remote" : "local", entry.path, false, contextRoot ?? (side === "remote" ? remotePath : localPath));
      return;
    }
    setEditors((current) => ({
      ...current,
      [side]: {
        paths: [...new Set([...current[side].paths, entry.path])],
        active: entry.path,
      },
    }));
    setEditorSide(side);
    setEditorVisible(true);
  }

  function updateEditorPath(side: BrowserSide, oldPath: string, newPath?: string) {
    setEditors((current) => {
      const editor = current[side];
      if (!editor.paths.includes(oldPath)) return current;
      const paths = newPath
        ? [...new Set(editor.paths.map((path) => path === oldPath ? newPath : path))]
        : editor.paths.filter((path) => path !== oldPath);
      return {
        ...current,
        [side]: {
          paths,
          active: editor.active === oldPath ? newPath ?? paths[paths.length - 1] ?? null : editor.active,
        },
      };
    });
  }

  function closeFileList(side: BrowserSide) {
    setFileList(null);
    setEditorVisible(false);
    if (side === "remote") void loadRemote(remotePath);
    else void loadLocal(localPath);
    requestAnimationFrame(() => {
      browserRef.current?.querySelector<HTMLElement>(`[data-sftp-drop-side="${side}"]`)?.focus();
    });
  }

  async function resolveConflicts(
    entries: PaneEntry[],
    destination: PaneEntry[],
    caseInsensitive = false,
    allowOverwrite = true,
  ) {
    const names = new Set(
      destination.map((entry) => fileNameKey(entry.name, caseInsensitive)),
    );
    const conflicts = entries.filter((entry) =>
      names.has(fileNameKey(entry.name, caseInsensitive)),
    );
    if (!conflicts.length) return entries;
    const choice = await new Promise<"overwrite" | "skip" | "cancel">(
      (resolve) =>
        setConflict({ names: conflicts.map((entry) => entry.name), resolve, allowOverwrite }),
    );
    setConflict(null);
    return choice === "cancel"
      ? []
      : choice === "overwrite"
        ? entries
        : entries.filter((entry) => !conflicts.includes(entry));
  }

  function beginCreateDirectory(side: "remote" | "local") {
    const parentPath = side === "remote" ? remotePath : localPath;
    if (
      !parentPath ||
      isTransferring ||
      loadingRemote ||
      loadingLocal ||
      actionBusy ||
      transferLock.current
    )
      return;
    setError(null);
    setDirectoryName("");
    setActionError(null);
    setCreateDirectorySide(side);
  }

  async function createDirectory() {
    const side = createDirectorySide;
    const parentPath = side === "remote" ? remotePath : localPath;
    const name = directoryName.trim();
    if (!side || !parentPath || isCreatingDirectory) return;
    if (!name) {
      setActionError("请输入目录名。");
      return;
    }
    if (!validDirectoryName(name)) {
      setActionError("目录名不能为空，且不能包含路径分隔符。");
      return;
    }
    const existing = side === "remote" ? remoteEntries : localEntries;
    if (existing.some((entry) => entry.name === name)) {
      setActionError("已存在同名项目。");
      return;
    }
    setActionError(null);
    setIsCreatingDirectory(true);
    try {
      if (isServerPane(side)) {
        if (!profileId) return;
        await sftpCreateDir(profileId, parentPath, name);
      } else {
        await sftpLocalCreateDir(parentPath, name);
      }
      await (side === "remote" ? loadRemote(parentPath) : loadLocal(parentPath));
      setCreateDirectorySide(null);
      setDirectoryName("");
    } catch (reason) {
      reportActionError(reason, "创建目录失败，请检查名称、访问权限和可用空间后重试。", "file_create_directory_failed");
    } finally {
      setIsCreatingDirectory(false);
    }
  }

  async function runBatch(
    direction: TransferDirection,
    entries: PaneEntry[],
    countEntryFiles: (entries: PaneEntry[]) => Promise<number[]>,
    transferOne: (entry: PaneEntry, operationId: string) => Promise<string | void>,
    refresh: () => Promise<void>,
  ) {
    fileProgressRef.current = {
      completedByOperation: new Map(),
      completedPaths: new Set(),
    };
    setIsTransferring(true);
    const batchId = createSftpOperationId(direction);
    setQueue((current) => [
      ...entries.map((entry) => ({
        batchId,
        path: entry.path,
        name: entry.name,
        status: "waiting" as const,
      })),
      ...current.filter((item) => item.status === "done" && item.localPath).slice(0, RECENT_DOWNLOAD_LIMIT),
    ]);
    setQueueExpanded(true);
    cancelRequestedRef.current = false;
    setError(null);
    setTransferSummary(null);
    let completed = 0;
    let failed = 0;
    let firstError: FileFailure | null = null;
    let totalFiles: number | null = null;
    try {
      setTransfer({
        direction,
        name: "正在统计文件…",
        transferred: 0,
        total: null,
        completedFiles: 0,
        totalFiles: null,
      });
      const fileCounts = await countEntryFiles(entries);
      totalFiles = fileCounts.reduce((sum, count) => sum + count, 0);
      for (const [index, entry] of entries.entries()) {
        if (cancelRequestedRef.current) break;
        setQueue((current) =>
          current.map((item) =>
            item.batchId === batchId && item.path === entry.path ? { ...item, status: "running" } : item,
          ),
        );
        const operationId = createSftpOperationId(direction);
        operationIdRef.current = operationId;
        setTransfer({
          direction,
          name: entry.name,
          transferred: 0,
          total: entry.isDir ? null : entry.size,
          completedFiles: completedFileCount(),
          totalFiles,
        });
        try {
          const localPath = await transferOne(entry, operationId);
          const completedFiles = completeOperationFiles(
            operationId,
            fileCounts[index],
          );
          setTransfer((current) =>
            current ? { ...current, completedFiles } : current,
          );
          completed += 1;
          setQueue((current) =>
            current.map((item) =>
              item.batchId === batchId && item.path === entry.path
                ? { ...item, status: "done", localPath: localPath ?? undefined }
                : item,
            ),
          );
        } catch (reason) {
          operationIdRef.current = null;
          if (direction === "copy") fileProgressRef.current.completedByOperation.delete(operationId);
          const failure = fileFailure(reason, "传输失败，请检查源文件、目标权限和连接后重试。", "file_transfer_failed");
          if (cancelRequestedRef.current) {
            if (direction === "copy" && !isFileCancellation(reason)) firstError = failure;
            break;
          }
          failed += 1;
          firstError ??= failure;
          setQueue((current) =>
            current.map((item) =>
              item.batchId === batchId && item.path === entry.path
                ? { ...item, status: "failed", error: failure.summary }
                : item,
            ),
          );
        }
      }
      await refresh();
      if (firstError) showFileFailure(firstError);
    } catch (reason) {
      if (!cancelRequestedRef.current) {
        firstError ??= fileFailure(reason, "准备传输失败，请检查所选文件和目录权限后重试。", "file_transfer_prepare_failed");
        failed = entries.length - completed;
        showFileFailure(firstError);
      }
    } finally {
      setQueue((current) =>
        current.map((item) =>
          item.status === "waiting" || item.status === "running"
            ? {
                ...item,
                status: cancelRequestedRef.current ? "cancelled" : "failed",
                error: firstError?.summary,
              }
            : item,
        ),
      );
      operationIdRef.current = null;
      setTransfer(null);
      setTransferSummary({
        cancelled: cancelRequestedRef.current && completed < entries.length,
        completed,
        failed,
        total: entries.length,
        completedFiles: completedFileCount(),
        totalFiles,
      });
      setIsTransferring(false);
    }
  }

  function cancelTransfer() {
    cancelRequestedRef.current = true;
    const operationId = operationIdRef.current;
    if (operationId) {
      void sftpCancelOperation(operationId).catch((reason: unknown) => {
        if (operationId === operationIdRef.current) reportFileError(reason, "取消请求未完成，请查看传输列表中的当前状态。", "file_transfer_cancel_failed");
      });
    }
  }

  const transferLock = useRef(false);
  async function transferEntries(
    direction: "upload" | "download",
    source: PaneEntry[] | (() => Promise<PaneEntry[]>),
    { external = false, queuedDownload }: { external?: boolean; queuedDownload?: QueuedDownload } = {},
  ) {
    const remoteCopy = rightRemote && !external && !queuedDownload;
    const sourceRemote = direction === "download" || remoteCopy;
    const destinationRemote = direction === "upload" || remoteCopy;
    if (
      !profileId ||
      (Array.isArray(source) && !source.length) ||
      (!queuedDownload && (!remotePath || loadingRemote)) ||
      (!queuedDownload && (remoteCopy || direction === "download") &&
        (!localPath || loadingLocal)) ||
      isTransferring ||
      actionBusy ||
      transferLock.current
    )
      return;
    transferLock.current = true;
    setTransferBusy(true);
    const directoryVersions = { ...requests.current };
    const remoteDestination = remotePath;
    const localDestination = queuedDownload?.destination ?? localPath;
    try {
      const entries = topLevelSelection(
        typeof source === "function" ? await source() : source,
        sourceRemote ? "remote" : "local",
      );
      if (!entries.length) return;
      const names = new Set<string>();
      for (const entry of entries) {
        const key = fileNameKey(
          entry.name,
          !destinationRemote && isWindows,
        );
        if (names.has(key))
          throw new Error(
            `所选项目中存在同名「${entry.name}」，请分批传输以避免互相覆盖。`,
          );
        names.add(key);
      }
      // Re-read the destination before checking collisions, including folders
      // created outside this window since its last refresh.
      const destinationPath = direction === "upload" ? remoteDestination : localDestination;
      const destination = destinationRemote
        ? await sftpList(profileId, destinationPath)
        : await sftpLocalList(destinationPath);
      if (remoteCopy && entries.some((entry) => entry.isSymlink)) {
        throw new Error("双栏复制不支持符号链接。");
      }
      const approved = await resolveConflicts(
        entries,
        destination.entries,
        !destinationRemote && isWindows,
        !remoteCopy,
      );
      if (!approved.length) return;
      await runBatch(
        remoteCopy ? "copy" : direction,
        approved,
        (items) =>
          countFiles(items, async (path) => {
            if (cancelRequestedRef.current) throw new Error("传输已取消。");
            return sourceRemote
              ? (await sftpList(profileId, path)).entries
              : (await sftpLocalList(path)).entries;
          }),
        async (entry, operationId) => {
          if (remoteCopy) {
            return sftpCopyRemote(
              profileId,
              entry.path,
              joinRemote(destination.path, entry.name),
              operationId,
            );
          }
          if (direction === "upload") {
            return entry.isDir && !entry.isSymlink
              ? sftpUploadDir(
                  profileId,
                  entry.path,
                  joinRemote(destination.path, entry.name),
                  operationId,
                )
              : sftpUpload(
                  profileId,
                  entry.path,
                  joinRemote(destination.path, entry.name),
                  operationId,
                );
          }
          const localPath = joinLocalChild(destination.path, entry.name);
          const download = entry.isDir && !entry.isSymlink ? sftpDownloadTree : sftpDownload;
          await download(profileId, entry.path, localPath, operationId);
          return localPath;
        },
        // Background completion must not move the user's current pane.
        async () => {
          if (direction === "upload") {
            if (
              currentPaths.current.remote === destination.path &&
              requests.current.remote === directoryVersions.remote
            )
              await loadRemote(destination.path);
          } else if (
            (remoteCopy || !rightRemote) &&
            currentPaths.current.local === destination.path &&
            requests.current.local === directoryVersions.local
          )
            await loadLocal(destination.path);
        },
      );
    } catch (reason) {
      reportFileError(reason, "准备传输失败，请检查所选文件和目录权限后重试。", "file_transfer_prepare_failed");
    } finally {
      transferLock.current = false;
      setTransferBusy(false);
    }
  }
  const currentPaths = useRef({ remote: remotePath, local: localPath });
  currentPaths.current = { remote: remotePath, local: localPath };

  const startPendingDownload = useEffectEvent((download: QueuedDownload) => {
    if (transferLock.current) return;
    setPendingDownloads((current) => current.filter((item) => item.id !== download.id));
    if (download.profileId === profileId) {
      void transferEntries("download", download.entries, { queuedDownload: download });
    }
  });

  useEffect(() => {
    const next = pendingDownloads[0];
    if (active && next && !transferBusy && !choosingDownloadDirectory
      && !action && !actionBusy && !createDirectorySide && !isCreatingDirectory) {
      startPendingDownload(next);
    }
  }, [active, pendingDownloads, transferBusy, choosingDownloadDirectory,
    action, actionBusy, createDirectorySide, isCreatingDirectory]);

  async function enqueueDownload(entries: PaneEntry[], chooseDestination = false) {
    if (!profileId || !entries.length || choosingDownloadDirectory || actionBusy || isCreatingDirectory) return;
    let destination = localPath;
    if (chooseDestination) {
      setChoosingDownloadDirectory(true);
      try {
        const picked = await open({
          defaultPath: rightDirectories.current.local,
          directory: true,
          multiple: false,
          title: "选择下载目录",
        });
        destination = (Array.isArray(picked) ? picked[0] : picked) ?? "";
      } catch (reason) {
        reportFileError(reason, "无法选择下载目录，请关闭其他文件选择窗口后重试。", "file_picker_failed");
        return;
      } finally {
        setChoosingDownloadDirectory(false);
      }
    }
    if (!destination) return;
    const download = {
      id: createSftpOperationId("download"),
      profileId,
      entries: topLevelSelection(entries, "remote"),
      destination,
    };
    setPendingDownloads((current) => [...current, download]);
    setQueueExpanded(true);
  }

  function removePendingDownload(id: string, path: string) {
    setPendingDownloads((current) => current
      .map((item) => item.id === id
        ? { ...item, entries: item.entries.filter((entry) => entry.path !== path) }
        : item)
      .filter((item) => item.entries.length > 0));
  }

  function revealDownload(path: string) {
    void revealItemInDir(path).catch((reason: unknown) => {
      reportFileError(reason, "无法打开下载位置，请确认文件或目录仍存在。", "file_reveal_failed");
    });
  }

  function uploadSelected() {
    return transferEntries("upload", selectedLocal);
  }
  function downloadSelected() {
    return rightRemote
      ? transferEntries("download", selectedRemote)
      : enqueueDownload(selectedRemote);
  }

  const paneDrag = useFilePaneDrag({
    root: browserRef,
    disabled:
      !profileId ||
      !remotePath ||
      !localPath ||
      transferBusy ||
      loadingRemote ||
      loadingLocal ||
      actionBusy ||
      isCreatingDirectory ||
      Boolean(action || conflict || createDirectorySide || fileList) ||
      (editorVisible && editors[editorSide].paths.length > 0),
    onSelect: (side, paths) =>
      (side === "remote" ? setSelectedRemotePaths : setSelectedLocalPaths)(
        new Set(paths),
      ),
    onDrop: (source, paths) => {
      const entries = (
        source === "remote" ? remoteCandidates : localCandidates
      ).filter((entry) => paths.includes(entry.path));
      void transferEntries(
        source === "remote" ? "download" : "upload",
        entries,
      );
    },
  });

  const nativeDrop = useNativeFileDrop({
    root: browserRef,
    targetKey: JSON.stringify([profileId, remotePath]),
    disabled:
      !active ||
      !profileId ||
      !remotePath ||
      transferBusy ||
      loadingRemote ||
      actionBusy ||
      isCreatingDirectory ||
      Boolean(action || conflict || createDirectorySide || fileList) ||
      (editorVisible && editors[editorSide].paths.length > 0),
    onDrop: (paths) => {
      void transferEntries("upload", () => nativeUploadEntries(paths, sftpLocalList), { external: true });
    },
    onError: reportFileError,
  });

  const resolveLocalPath = useCallback(async (input: string, current: string) => {
    const home = localAddressNeedsHome(input) ? await sftpLocalHome() : undefined;
    return resolveLocalAddress(input, current, { windows: isWindows, home });
  }, []);

  const resolveRemotePath = useCallback(async (input: string, current: string) => {
    const value = addressText(input);
    const home = profileId && (value === "~" || value.startsWith("~/"))
      ? await sftpHome(profileId)
      : undefined;
    return resolveRemoteAddress(input, current, home);
  }, [profileId]);

  async function navigateAddress(side: BrowserSide) {
    const input = inputsRef.current[side];
    const current = currentPaths.current[side];
    const version = requests.current[side];
    const stillCurrent = () =>
      inputsRef.current[side] === input && requests.current[side] === version;
    try {
      if (input === current || !addressText(input)) return;
      const resolve = isServerPane(side) ? resolveRemotePath : resolveLocalPath;
      const resolved = await resolve(input, current);
      if (stillCurrent())
        await (side === "local" ? loadLocal(resolved) : loadRemote(resolved));
    } catch (reason) {
      if (!stillCurrent()) return;
      (side === "local" ? setLocalInput : setRemoteInput)((value) =>
        navigationInputAfterFailure(value, input, current),
      );
      reportDirectoryError(reason, "无法解析目录路径，请检查输入格式后重试。", "file_path_resolution_failed", side);
    }
  }

  function toggleRightFileSystem() {
    if (transferLock.current || actionBusy || action || createDirectorySide) return;
    if (editors.local.paths.length) {
      setError("请先关闭右栏打开的文件，再切换文件来源。");
      return;
    }
    ++requests.current.local;
    setLoadingLocal(true);
    setLocalPath("");
    setLocalInput("");
    setLocalEntries([]);
    setSelectedLocalPaths(new Set());
    setLocalAnchor(null);
    setLocalSearch("");
    setHistory((current) => ({ ...current, local: { paths: [], index: -1 } }));
    setRightRemote((current) => !current);
  }

  function pane(side: BrowserSide) {
    const remote = side === "remote";
    const server = isServerPane(side);
    const load = remote ? loadRemote : loadLocal;
    const path = remote ? remotePath : localPath;
    const selection = remote ? selectedRemote : selectedLocal;
    return (
      <FilePane
        side={side}
        fileSystem={server ? "remote" : "local"}
        connectionName={server ? remoteName : undefined}
        connectionAddress={server ? remoteEndpoint : undefined}
        scopedRemoteRoot={remote && singleRemote}
        sourceAction={!remote && profileId && !singleRemote ? (
          <IconButton
            active={rightRemote}
            aria-pressed={rightRemote}
            disabled={transferBusy || actionBusy || isCreatingDirectory}
            label={rightRemote ? "右栏切换到本机" : "右栏切换到服务器或 JumpServer 资产"}
            onClick={toggleRightFileSystem}
          >
            <Icon name={rightRemote ? "monitor" : "server"} />
          </IconButton>
        ) : undefined}
        transferLabel={rightRemote ? "复制到另一栏" : undefined}
        entries={remote ? visibleRemoteEntries : visibleLocalEntries}
        totalCount={
          remote
            ? remoteResults.active
              ? remoteResults.scanned
              : remoteEntries.length
            : localResults.active
              ? localResults.scanned
              : localEntries.length
        }
        searchScope={searchOptions[side].scope}
        searchDepth={searchOptions[side].depth}
        searchState={remote ? remoteResults : localResults}
        onSearchScope={(scope) =>
          setSearchOptions((current) => ({ ...current, [side]: { ...current[side], scope } }))
        }
        onSearchDepth={(depth) =>
          setSearchOptions((current) => ({ ...current, [side]: { ...current[side], depth } }))
        }
        onReveal={(entry) =>
          void load(server ? remoteParent(entry.path) : localParent(entry.path))
        }
        isLoading={remote ? loadingRemote : loadingLocal}
        disabled={actionBusy || isCreatingDirectory || (server && !profileId)}
        mutationsDisabled={transferBusy}
        path={remote ? remoteInput : localInput}
        currentPath={path}
        search={remote ? remoteSearch : localSearch}
        selectedPaths={remote ? selectedRemotePaths : selectedLocalPaths}
        roots={server ? undefined : localRoots}
        history={history[side]}
        showHidden={showHidden}
        sort={sort[side]}
        onHistory={(index) => void load(history[side].paths[index], index)}
        onNavigate={(next) => void load(next)}
        onPathSubmit={() => void navigateAddress(side)}
        resolvePath={server ? resolveRemotePath : resolveLocalPath}
        listDirectories={server ? listRemoteSearch : listLocalSearch}
        windowsPaths={!server && isWindows}
        atRoot={server ? isRemoteRoot(path) : isLocalRoot(path)}
        onRefresh={() => void load(path)}
        onUp={() => void load(server ? remoteParent(path) : localParent(path))}
        onHome={() => {
          const request = ++requests.current[side];
          void (server && profileId ? sftpHome(profileId) : sftpLocalHome())
            .then((home) => { if (request === requests.current[side]) return load(home); })
            .catch((reason: unknown) => {
              if (request === requests.current[side]) reportDirectoryError(reason, "读取主目录失败，请检查连接和访问权限后重试。", "file_home_read_failed", side);
            });
        }}
        onSelect={remote ? selectRemote : selectLocal}
        onSelection={remote ? setSelectedRemotePaths : setSelectedLocalPaths}
        onEnter={(entry) => enterEntry(side, entry)}
        onOpenFileList={(path) => {
          if (onOpenEditor) { onOpenEditor(server ? "remote" : "local", path, true); return; }
          setEditorVisible(false);
          setFileList({ side, path });
        }}
        onOpenEditor={onOpenEditor && (!server || profileId) ? () => {
          const entry = selection.length === 1 ? selection[0] : undefined;
          onOpenEditor(server ? "remote" : "local", entry?.path ?? path, entry?.isDir ?? true, entry && !entry.isDir ? path : undefined);
        } : undefined}
        onCreate={(file) =>
          file ? beginAction(side, "file") : beginCreateDirectory(side)
        }
        onRename={() => beginAction(side, "rename")}
        onDelete={() => beginAction(side, "delete")}
        transferDisabled={!remotePath || !localPath || loadingRemote || loadingLocal ||
          (remote && !rightRemote ? choosingDownloadDirectory : transferBusy)}
        onTransfer={() => void (remote ? downloadSelected() : uploadSelected())}
        downloadAsDisabled={choosingDownloadDirectory}
        onDownloadAs={server ? () => void enqueueDownload(selection, true) : undefined}
        onCopy={() => {
          void navigator.clipboard
            .writeText(selection.map((entry) => entry.path).join("\n"))
            .catch(() => setError("复制路径失败，请检查剪贴板权限。"));
        }}
        onBeginDrag={(event, name, paths) =>
          paneDrag.begin(event, side, name, paths)
        }
        isDropTarget={
          paneDrag.preview?.target === side || (remote && nativeDrop.isOver)
        }
        isExternalDropTarget={remote && nativeDrop.isOver}
        onSort={(key) =>
          setSort((current) => ({
            ...current,
            [side]: {
              key,
              descending:
                current[side].key === key ? !current[side].descending : false,
            },
          }))
        }
        onHidden={() => setShowHidden((current) => !current)}
        setSearch={remote ? setRemoteSearch : setLocalSearch}
        setPath={remote ? setRemoteInput : setLocalInput}
      />
    );
  }

  const queueSize = queue.length + pendingDownloads.reduce((sum, item) => sum + item.entries.length, 0);
  const actionErrorNotice = actionError ? (
    <div className="sftp-action-error" role="alert">
      <p><Icon name="info" width="15" height="15" aria-hidden="true" /><span>{actionError}</span></p>
      {actionErrorCode ? <ErrorDetails key={actionErrorCode} code={actionErrorCode} /> : null}
    </div>
  ) : null;

  return (
    <section
      ref={browserRef}
      onClickCapture={paneDrag.suppressClick}
      aria-label="SFTP 双栏文件管理器"
      className="sftp-dual-browser"
      onContextMenu={
        disableContextMenu ? (event) => event.preventDefault() : undefined
      }
    >
      <div
        className="sftp-dual-browser__files"
        inert={Boolean(fileList) || (editorVisible && editors[editorSide].paths.length > 0)}
      >
        {pane("remote")}
        {pane("local")}
        {error ? (
          <div role="alert" className="sftp-dual-browser__error">
            <div className="sftp-dual-browser__error-message"><p>{error}</p>{errorCode ? <ErrorDetails key={errorCode} code={errorCode} /> : null}</div>
            <IconButton
              label="关闭错误提示"
              onClick={() => setError(null)}
            >
              <Icon name="close" width="14" height="14" />
            </IconButton>
          </div>
        ) : null}
        <div className="sftp-dual-browser__queue-bar">
          <button
            type="button"
            onClick={() => setQueueExpanded((current) => !current)}
            aria-expanded={queueExpanded}
          >
            <Icon name={queueExpanded ? "chevron-down" : "chevron-right"} width="14" height="14" />
            传输列表
            {queueSize
              ? ` (${queue.filter((item) => item.status === "done").length}/${queueSize})`
              : ""}
          </button>
          <span>
            {isTransferring
              ? "传输中 · 可以继续浏览目录"
              : rightRemote
                ? "打开两侧目标目录，拖拽即可复制"
                : "拖拽文件到另一侧即可传输"}
          </span>
          {(["remote", "local"] as const).map((side) =>
            editors[side].paths.length ? (
              <button
                key={side}
                type="button"
                onClick={() => {
                  setEditorSide(side);
                  setEditorVisible(true);
                }}
              >
                <Icon name="edit" width="14" height="14" />
                {isServerPane(side) ? "服务器" : "本机"}编辑 (
                {editors[side].paths.length})
              </button>
            ) : null,
          )}
          <div className="sftp-dual-browser__workspace-actions">
            {onOpenSshTerminal ? (
              <button type="button" onClick={onOpenSshTerminal} title="打开 SSH 终端" aria-label="打开 SSH 终端">
                <Icon name="terminalTool" height="14" width="14" />
                <span>打开 SSH 终端</span>
              </button>
            ) : null}
            {onOpenInTerminal && remotePath ? (
              <IconButton
                label="在终端中打开服务器目录"
                onClick={() => onOpenInTerminal(remotePath)}
              >
                <Icon name="folderOpen" height="14" width="14" />
              </IconButton>
            ) : null}
          </div>
        </div>
        {queueExpanded ? (
          <div
            className="sftp-dual-browser__queue"
            aria-label="传输列表"
            aria-live="polite"
          >
            {queueSize ? (
              <>
                {queue.map((item) => (
                  <div key={`${item.batchId}:${item.path}`} title={item.error ?? item.localPath ?? item.path}>
                    <Icon
                      name={
                        item.status === "done"
                          ? "check"
                          : item.status === "failed"
                            ? "info"
                            : "file"
                      }
                      width="14"
                      height="14"
                    />
                    <span>{item.name}</span>
                    <small>
                      {
                        {
                          waiting: "等待中",
                          running: "传输中",
                          done: "已完成",
                          failed: "失败",
                          cancelled: "已取消",
                        }[item.status]
                      }
                      {item.error ? ` · ${item.error}` : ""}
                    </small>
                    {item.localPath ? (
                      <IconButton label={`打开所在目录：${item.name}`} onClick={() => {
                        if (item.localPath) revealDownload(item.localPath);
                      }}>
                        <Icon name="folderOpen" width="14" height="14" />
                      </IconButton>
                    ) : null}
                  </div>
                ))}
                {pendingDownloads.flatMap((download) => download.entries.map((entry) => (
                  <div key={`${download.id}:${entry.path}`} title={download.destination}>
                    <Icon name="file" width="14" height="14" />
                    <span>{entry.name}</span>
                    <small>等待中</small>
                    <IconButton label={`取消等待下载：${entry.name}`} onClick={() => removePendingDownload(download.id, entry.path)}>
                      <Icon name="close" width="14" height="14" />
                    </IconButton>
                  </div>
                )))}
              </>
            ) : (
              <p>暂无传输任务。选择文件后上传或下载，支持整个目录。</p>
            )}
          </div>
        ) : null}
        {transferSummary ? (
          <p role="status" className="sftp-dual-browser__summary">
            {transferSummary.cancelled ? "传输已取消：" : "传输完成："}
            {transferSummary.totalFiles === null
              ? `成功 ${transferSummary.completed}，失败 ${transferSummary.failed}，共 ${transferSummary.total} 项。`
              : `已完成 ${transferSummary.completedFiles} / ${transferSummary.totalFiles} 个文件；成功 ${transferSummary.completed}，失败 ${transferSummary.failed} 项。`}
          </p>
        ) : null}

      </div>
      {transfer ? (
        <FileTransferProgress
          {...transfer}
          detail={transfer.totalFiles === null ? "正在统计文件…" : `文件 ${Math.min(transfer.completedFiles + 1, transfer.totalFiles)} / ${transfer.totalFiles}`}
          onCancel={cancelTransfer}
        />
      ) : null}
      {(["remote", "local"] as const).map((side) => {
        const treePath = fileList?.side === side ? fileList.path : undefined;
        const editor = editors[side];
        const showEditor = editorVisible && editorSide === side && editor.paths.length > 0;
        if (!treePath && !editor.paths.length) return null;
        const treeProps = treePath ? {
          activeFilePath: showEditor ? editor.active : null,
          initialRootPath: treePath,
          onClose: () => closeFileList(side),
          onFileRemoved: (path: string) => updateEditorPath(side, path),
          onFileRenamed: (oldPath: string, newPath: string) => updateEditorPath(side, oldPath, newPath),
          onOpenFile: (entry: PaneEntry, rootPath?: string) => enterEntry(side, entry, rootPath),
        } : null;
        return (
          <div
            key={side}
            className="sftp-dual-browser__editor"
            hidden={!treePath && !showEditor}
          >
            {treeProps && (
              <div className="sftp-dual-browser__file-tree" data-with-editor={showEditor}>
                {isServerPane(side) && profileId
                  ? <RemoteFileTree {...treeProps} profileId={profileId} />
                  : <LocalFileTree {...treeProps} />}
              </div>
            )}
            {editor.paths.length > 0 && (
              <div className="sftp-dual-browser__editor-content" hidden={!showEditor}>
                <RemoteFileEditor
                  profileId={profileId ?? "local"}
                  fileSystem={isServerPane(side) ? "remote" : "local"}
                  editorOptions={editorOptions}
                  activePath={editor.active}
                  filePaths={editor.paths}
                  backLabel={treePath ? "返回文件列表" : "返回双栏"}
                  onCloseFile={(path) => updateEditorPath(side, path)}
                  onSelectFile={(path) =>
                    setEditors((current) => ({
                      ...current,
                      [side]: { ...current[side], active: path },
                    }))
                  }
                  onShowTerminal={() => setEditorVisible(false)}
                />
              </div>
            )}
          </div>
        );
      })}
      {paneDrag.preview
        ? createPortal(
            <div
              className="sftp-dual-browser__drag-preview"
              style={{ left: paneDrag.preview.x, top: paneDrag.preview.y }}
            >
              <Icon
                name={
                  paneDrag.preview.target === "remote"
                    ? "upload"
                    : paneDrag.preview.target === "local"
                      ? "download"
                      : "file"
                }
                width="16"
                height="16"
              />
              <span>
                {paneDrag.preview.name}
                {paneDrag.preview.count > 1
                  ? ` 等 ${paneDrag.preview.count} 项`
                  : ""}
              </span>
              <small>
                {paneDrag.preview.target && rightRemote
                  ? "松开复制"
                  : paneDrag.preview.target === "remote"
                  ? "松开上传"
                  : paneDrag.preview.target === "local"
                    ? "松开下载"
                    : "拖到另一侧文件列表"}
              </small>
            </div>,
            document.body,
          )
        : null}
      {conflict && active ? (
        <SftpDialog onCancel={() => conflict.resolve("cancel")}>
          <div
            className="sftp-create-directory__dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sftp-conflict-title"
          >
            <h2 id="sftp-conflict-title">
              目标目录存在 {conflict.names.length} 个同名项目
            </h2>
            {conflict.allowOverwrite ? <p>
              覆盖会替换同名文件，目录会合并；目录内同名文件也会覆盖。此操作不可撤销。
            </p> : null}
            <p>{conflict.names.join("、")}</p>
            <div className="sftp-create-directory__actions">
              <button
                autoFocus
                type="button"
                onClick={() => conflict.resolve("cancel")}
              >
                取消
              </button>
              <button type="button" onClick={() => conflict.resolve("skip")}>
                跳过同名项目
              </button>
              {conflict.allowOverwrite ? <button
                type="button"
                onClick={() => conflict.resolve("overwrite")}
              >
                覆盖并继续
              </button> : null}
            </div>
          </div>
        </SftpDialog>
      ) : null}
      {action ? (
        <SftpDialog busy={actionBusy} onCancel={() => setAction(null)}>
          <form
            className="sftp-create-directory__dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sftp-action-title"
            onSubmit={(event) => {
              event.preventDefault();
              void applyAction();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !actionBusy) setAction(null);
            }}
          >
            <h2 id="sftp-action-title">
              {action.kind === "delete"
                ? `删除 ${action.entries.length} 个项目？`
                : action.kind === "rename"
                  ? "重命名"
                  : "新建文件"}
            </h2>
            <p>
              {isServerPane(action.side) ? "服务器" : "本机"} ·{" "}
              {action.kind === "rename" && action.entries[0]
                ? isServerPane(action.side)
                  ? remoteParent(action.entries[0].path)
                  : localParent(action.entries[0].path)
                : action.side === "remote"
                  ? remotePath
                  : localPath}
            </p>
            {action.kind === "delete" ? (
              <>
                <p>将永久删除所选文件及目录中的全部内容，此操作不可撤销。</p>
                <p>{action.entries.map((entry) => entry.path).join("、")}</p>
              </>
            ) : (
              <label>
                <span>名称</span>
                <input
                  autoFocus
                  onFocus={(event) => event.currentTarget.select()}
                  value={actionName}
                  disabled={actionBusy}
                  onChange={(event) => setActionName(event.currentTarget.value)}
                />
              </label>
            )}
            {actionErrorNotice}
            <div className="sftp-create-directory__actions">
              <button
                autoFocus={action.kind === "delete"}
                type="button"
                disabled={actionBusy}
                onClick={() => setAction(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className={action.kind === "delete" ? "button--danger" : undefined}
                disabled={
                  actionBusy || (action.kind !== "delete" && !actionName.trim())
                }
              >
                {actionBusy
                  ? "处理中…"
                  : action.kind === "delete"
                    ? "永久删除"
                    : "确定"}
              </button>
            </div>
          </form>
        </SftpDialog>
      ) : null}
      {createDirectorySide ? (
        <SftpDialog
          busy={isCreatingDirectory}
          onCancel={() => setCreateDirectorySide(null)}
        >
          <form
            aria-labelledby="sftp-create-directory-title"
            className="sftp-create-directory__dialog"
            onSubmit={(event) => {
              event.preventDefault();
              void createDirectory();
            }}
            role="dialog"
            aria-modal="true"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !isCreatingDirectory)
                setCreateDirectorySide(null);
            }}
          >
            <h2 id="sftp-create-directory-title">
              新建{isServerPane(createDirectorySide) ? "服务器" : "本机"}目录
            </h2>
            <p>{createDirectorySide === "remote" ? remotePath : localPath}</p>
            <label>
              <span>目录名</span>
              <input
                autoFocus
                disabled={isCreatingDirectory}
                onChange={(event) =>
                  setDirectoryName(event.currentTarget.value)
                }
                placeholder="例如：备份"
                value={directoryName}
              />
            </label>
            {actionErrorNotice}
            <div className="sftp-create-directory__actions">
              <button
                disabled={isCreatingDirectory}
                onClick={() => setCreateDirectorySide(null)}
                type="button"
              >
                取消
              </button>
              <button
                disabled={isCreatingDirectory || !directoryName.trim()}
                type="submit"
              >
                {isCreatingDirectory ? "创建中…" : "创建"}
              </button>
            </div>
          </form>
        </SftpDialog>
      ) : null}
    </section>
  );
}
