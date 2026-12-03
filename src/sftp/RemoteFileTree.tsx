import { FileTransferProgress } from "./FileTransferProgress";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useConfirmation } from "../ui/useConfirmation";
import {
  createSftpOperationId,
  onSftpTransferProgress,
  sftpCancelOperation,
  sftpCreateDir,
  sftpCreateFile,
  sftpDeletePreview,
  sftpDeleteRecursive,
  sftpFileInfo,
  sftpHome,
  sftpList,
  sftpMoveEntries,
  sftpRename,
  sftpSetPermissions,
  type SftpEntry,
} from "../services/sftpService";
import { Icon } from "../ui/Icon";
import { handleMenuNavigation, dismissMenu } from "../ui/menuNavigation";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { FileEntryIcon } from "./FileEntryIcon";
import { useFileTreeDirectories } from "./useFileTreeDirectories";
import { FileTreeFailure } from "./FileTreeFailure";
import { fileFailure, isFileCancellation, type FileFailure } from "./fileFailure";
import { validFileName as validEntryName } from "./fileNames";
import { useFileTreeTransfers } from "./useFileTreeTransfers";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { topLevelSelection } from "./recursiveSearch";

interface RemoteFileTreeProps {
  activeFilePath: string | null;
  initialRootPath?: string;
  onFileRemoved: (path: string) => void;
  onFileRenamed: (oldPath: string, newPath: string) => void;
  onOpenFile: (entry: SftpEntry, rootPath: string) => void;
  profileId: string;
  onClose: () => void;
}

interface InlineAction {
  entry?: SftpEntry;
  kind: "createDirectory" | "createFile" | "rename";
  parentPath: string;
}

interface ExplorerContextMenu {
  entry: SftpEntry;
  maxHeight: number;
  x: number;
  y: number;
}

interface TransferStatus {
  direction: "delete" | "download" | "upload";
  name: string;
  transferred: number;
  total: number | null;
}

interface TransferSummary {
  completed: number;
  failed: number;
  total: number;
  cancelled?: boolean;
}

interface MutationTask {
  rootPath: string;
  navigation: number;
  operationId: string | null;
  cancelled: boolean;
  cancelling: boolean;
}

interface PointerDragState {
  active: boolean;
  name: string;
  path: string;
  pointerId: number;
  startX: number;
  startY: number;
}

interface PointerDragPreview {
  count: number;
  name: string;
  x: number;
  y: number;
}

interface DeleteConfirmation {
  rootPath: string;
  navigation: number;
  entries: SftpEntry[];
  files: number;
  directories: number;
  symlinks: number;
  paths: string[];
  truncated: boolean;
}

function pathName(path: string): string {
  if (path === "/") {
    return "/";
  }
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || "/";
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || Number.isInteger(value) ? 0 : 1)} ${units[unit]}`;
}

function parentRemotePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const separator = trimmed.lastIndexOf("/");
  if (separator <= 0) {
    return "/";
  }
  return trimmed.slice(0, separator);
}

function isNestedRemotePath(path: string, parent: string): boolean {
  return path.startsWith(`${parent.replace(/\/+$/, "")}/`);
}

/**
 * Compact, lazy remote directory tree used beside an active SSH terminal. It
 * deliberately reuses the existing SFTP service, so it retains the same TOFU
 * host-key validation and one-per-host SFTP connection behaviour as FileBrowser.
 */
export function RemoteFileTree(props: RemoteFileTreeProps) {
  return <RemoteFileTreeContent key={props.profileId} {...props} />;
}

function RemoteFileTreeContent({
  activeFilePath,
  initialRootPath,
  onFileRemoved,
  onFileRenamed,
  onOpenFile,
  profileId,
  onClose,
}: RemoteFileTreeProps) {
  const home = useCallback(() => sftpHome(profileId), [profileId]);
  const list = useCallback((path: string) => sftpList(profileId, path), [profileId]);
  const { rootPath, pathInput, setPathInput, directories, rootError, rootLoading,
    loadRoot: loadTreeRoot, refreshDirectory, toggleDirectory, retryRoot, retryDirectory, getNavigationVersion } = useFileTreeDirectories({
    identity: profileId, initialRootPath, home, list,
    failureSummary: "读取服务器目录失败，请检查路径、访问权限和连接后重试。",
  });
  const [transferStatus, setTransferStatus] = useState<TransferStatus | null>(null);
  const [transferSummary, setTransferSummary] = useState<TransferSummary | null>(null);
  const [remoteDropTargetPath, setRemoteDropTargetPath] = useState<string | null>(null);
  const [pointerDragPreview, setPointerDragPreview] = useState<PointerDragPreview | null>(null);
  const [isMutating, setIsMutating] = useState(false);
  const fileTransfers = useFileTreeTransfers({ profileId, disabled: isMutating, refresh: refreshDirectory });
  const { busy: isTransferring, uploadFiles, downloadEntries } = fileTransfers;
  useEffect(() => { if (isTransferring) setTransferSummary(null); }, [isTransferring]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [inlineAction, setInlineAction] = useState<InlineAction | null>(null);
  const [inlineName, setInlineName] = useState("");
  const [actionError, setActionError] = useState<FileFailure | string | null>(null);
  const [contextMenu, setContextMenu] = useState<ExplorerContextMenu | null>(null);
  useEffect(() => {
    setSelectedPaths(new Set());
    setSelectionAnchor(null);
    setContextMenu(null);
    setInlineAction(null);
  }, [profileId, rootPath]);
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null);
  const [propertiesEntry, setPropertiesEntry] = useState<{ entry: SftpEntry; profileId: string } | null>(null);
  useEffect(() => setPropertiesEntry(null), [profileId]);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const treeBodyRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const contextTriggerRef = useRef<HTMLElement | null>(null);
  function closeContextMenu() { dismissMenu(() => setContextMenu(null), contextMenu ? contextTriggerRef.current : null); }
  const mutationTaskRef = useRef<MutationTask | null>(null);
  const mounted = useRef(true);
  const currentRoot = useRef(rootPath);
  currentRoot.current = rootPath;
  const remoteDragPathsRef = useRef<string[] | null>(null);
  const remoteDropTargetRef = useRef<string | null>(null);
  const pointerDragRef = useRef<PointerDragState | null>(null);
  const suppressClickRef = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; mutationTaskRef.current = null; };
  }, []);
  function isCurrentMutation(task: MutationTask) {
    return mounted.current && mutationTaskRef.current === task && currentRoot.current === task.rootPath
      && getNavigationVersion() === task.navigation;
  }
  function beginMutation(): MutationTask | null {
    if (!mounted.current || !rootPath) return null;
    if (mutationTaskRef.current && isCurrentMutation(mutationTaskRef.current)) return null;
    const task = { rootPath, navigation: getNavigationVersion(), operationId: null, cancelled: false, cancelling: false };
    mutationTaskRef.current = task;
    setIsMutating(true);
    setActionError(null);
    setTransferStatus(null);
    setTransferSummary(null);
    return task;
  }
  function finishMutation(task: MutationTask) {
    if (mutationTaskRef.current !== task) return;
    mutationTaskRef.current = null;
    setIsMutating(false);
  }
  const navigationVersion = getNavigationVersion();
  useEffect(() => {
    setDeleteConfirmation(confirmation => confirmation && (confirmation.rootPath !== rootPath || confirmation.navigation !== navigationVersion) ? null : confirmation);
    setTransferSummary(null);
    setActionError(null);
    setContextMenu(null);
    setInlineAction(null);
    const task = mutationTaskRef.current;
    if (!task || isCurrentMutation(task)) return;
    mutationTaskRef.current = null;
    setIsMutating(false);
    setTransferStatus(null);
    setDeleteConfirmation(null);
  }, [rootPath, navigationVersion]);

  const loadRoot = useCallback(async (requestedPath?: string) => {
    setActionError(null);
    await loadTreeRoot(requestedPath);
  }, [loadTreeRoot]);

  useEffect(() => {
    inlineInputRef.current?.focus();
    inlineInputRef.current?.select();
  }, [inlineAction]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKeyDown);
    treeBodyRef.current?.addEventListener("scroll", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKeyDown);
      treeBodyRef.current?.removeEventListener("scroll", close);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) {
      return;
    }
    contextMenuRef.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const menu = contextMenuRef.current.getBoundingClientRect();
    const panel = panelRef.current?.getBoundingClientRect();
    const margin = 8;
    const left = panel?.left ?? 0;
    const top = panel?.top ?? 0;
    const right = panel?.right ?? window.innerWidth;
    const bottom = panel?.bottom ?? window.innerHeight;
    const x = Math.max(left + margin, Math.min(contextMenu.x, right - menu.width - margin));
    const y = Math.max(top + margin, Math.min(contextMenu.y, bottom - menu.height - margin));
    if (x !== contextMenu.x || y !== contextMenu.y) {
      setContextMenu((current) => current ? { ...current, x, y } : null);
    }
  }, [contextMenu]);

  useEffect(() => {
    const unlisten = onSftpTransferProgress((progress) => {
      if (
        progress.profileId !== profileId
        || !mutationTaskRef.current || !isCurrentMutation(mutationTaskRef.current)
        || progress.operationId !== mutationTaskRef.current.operationId
      ) {
        return;
      }
      setTransferStatus((current) => current
        ? {
            ...current,
            name: progress.name,
            transferred: progress.transferred,
            total: progress.total,
          }
        : current);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [profileId]);

  function visibleEntries(): SftpEntry[] {
    const entries: SftpEntry[] = [];
    const append = (path: string) => {
      const directory = directories[path];
      if (!directory?.expanded || !directory.entries) {
        return;
      }
      for (const entry of directory.entries) {
        entries.push(entry);
        if (entry.isDir) {
          append(entry.path);
        }
      }
    };
    if (rootPath) {
      append(rootPath);
    }
    return entries;
  }

  function selectEntry(event: React.MouseEvent, entry: SftpEntry) {
    const paths = visibleEntries().map((item) => item.path);
    const isToggle = event.metaKey || event.ctrlKey;
    if (event.shiftKey && selectionAnchor) {
      const first = paths.indexOf(selectionAnchor);
      const last = paths.indexOf(entry.path);
      if (first >= 0 && last >= 0) {
        const range = paths.slice(Math.min(first, last), Math.max(first, last) + 1);
        setSelectedPaths(new Set(range));
        return;
      }
    }
    if (isToggle) {
      setSelectedPaths((current) => {
        const next = new Set(current);
        if (next.has(entry.path)) {
          next.delete(entry.path);
        } else {
          next.add(entry.path);
        }
        return next;
      });
    } else {
      setSelectedPaths(new Set([entry.path]));
    }
    setSelectionAnchor(entry.path);
  }

  function selectedEntries() {
    const byPath = new Map(visibleEntries().map((entry) => [entry.path, entry]));
    return [...selectedPaths].flatMap((path) => {
      const entry = byPath.get(path);
      return entry ? [entry] : [];
    });
  }

  function selectedDirectoryPath() {
    const entries = selectedEntries();
    return entries.length === 1 && entries[0].isDir ? entries[0].path : rootPath;
  }

  const downloadEntry = (entry: SftpEntry) => downloadEntries([entry]);

  function directoryAtClientPoint(clientX: number, clientY: number): string | null {
    const body = treeBodyRef.current;
    if (!body) {
      return null;
    }
    const bounds = body.getBoundingClientRect();
    if (clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom) {
      return null;
    }
    const element = document.elementFromPoint(clientX, clientY);
    if (!element || !body.contains(element)) return null;
    const directory = element.closest<HTMLElement>("[data-remote-directory]");
    if (directory && body.contains(directory)) {
      return directory.dataset.remoteDirectory ?? rootPath;
    }
    return rootPath || null;
  }

  const { isOver: isDragOver, target: dropTargetPath } = useNativeFileDrop({
    root: panelRef,
    targetKey: JSON.stringify([profileId, rootPath]),
    disabled: !rootPath || isTransferring || isMutating || Boolean(inlineAction || deleteConfirmation || propertiesEntry),
    resolveTarget: point => directoryAtClientPoint(point.x, point.y),
    onDrop: (paths, target) => { if (target) void uploadFiles(paths, target); },
    onError: fileTransfers.reportError,
  });

  function beginInlineAction(action: InlineAction) {
    closeContextMenu();
    setActionError(null);
    setInlineAction(action);
    setInlineName(action.kind === "rename" ? action.entry?.name ?? "" : "");
  }

  async function submitInlineAction() {
    if (!inlineAction || isMutating) {
      return;
    }
    const name = inlineName.trim();
    if (!validEntryName(name)) {
      setActionError("名称不能为空，且不能包含路径分隔符。");
      return;
    }

    const task = beginMutation();
    if (!task) return;
    try {
      if (inlineAction.kind === "createDirectory") {
        await sftpCreateDir(profileId, inlineAction.parentPath, name);
      } else if (inlineAction.kind === "createFile") {
        const path = await sftpCreateFile(profileId, inlineAction.parentPath, name);
        if (!isCurrentMutation(task)) return;
        onOpenFile({
          isDir: false,
          isSymlink: false,
          modified: null,
          name,
          path,
          size: 0,
        }, rootPath);
      } else if (inlineAction.entry) {
        const path = await sftpRename(profileId, inlineAction.entry.path, name);
        if (mounted.current) onFileRenamed(inlineAction.entry.path, path);
      }
      if (!isCurrentMutation(task)) return;
      setInlineAction(null);
      setInlineName("");
      await refreshDirectory(inlineAction.parentPath);
    } catch (error) {
      if (isCurrentMutation(task)) setActionError(fileFailure(error, "服务器文件操作失败，请检查名称、访问权限和连接后重试。", "file_action_failed"));
    } finally {
      finishMutation(task);
    }
  }

  async function requestDelete(entries: SftpEntry[]) {
    const targets = topLevelSelection(entries, "remote");
    if (targets.length === 0 || isMutating) {
      return;
    }
    const task = beginMutation();
    if (!task) return;
    try {
      const previews = await Promise.all(targets.map((entry) => sftpDeletePreview(profileId, entry.path)));
      if (!isCurrentMutation(task)) return;
      setDeleteConfirmation({
        rootPath: task.rootPath,
        navigation: task.navigation,
        entries: targets,
        files: previews.reduce((total, preview) => total + preview.files, 0),
        directories: previews.reduce((total, preview) => total + preview.directories, 0),
        symlinks: previews.reduce((total, preview) => total + preview.symlinks, 0),
        paths: previews.flatMap((preview) => preview.paths).slice(0, 100),
        truncated: previews.some((preview) => preview.truncated) || previews.flatMap((preview) => preview.paths).length > 100,
      });
    } catch (error) {
      if (isCurrentMutation(task)) setActionError(fileFailure(error, "无法预览删除范围，请检查文件访问权限和连接后重试。", "file_delete_preview_failed"));
    } finally {
      finishMutation(task);
    }
  }

  async function confirmDelete() {
    if (!deleteConfirmation || isMutating) {
      return;
    }
    const confirmation = deleteConfirmation;
    if (confirmation.rootPath !== rootPath || confirmation.navigation !== getNavigationVersion()) {
      setDeleteConfirmation(null);
      return;
    }
    const task = beginMutation();
    if (!task) return;
    setDeleteConfirmation(null);
    let completed = 0;
    let failed = 0;
    try {
      for (const entry of confirmation.entries) {
        if (!isCurrentMutation(task) || task.cancelled) break;
        const operationId = createSftpOperationId("delete");
        task.operationId = operationId;
        setTransferStatus({ direction: "delete", name: entry.name, transferred: 0, total: null });
        try {
          const result = await sftpDeleteRecursive(profileId, entry.path, operationId);
          if (!result.cancelled && mounted.current) onFileRemoved(entry.path);
          if (!isCurrentMutation(task)) return;
          if (result.cancelled) {
            task.cancelled = true;
            setActionError("删除已取消，未处理的项目将保留。");
            break;
          }
          completed++;
        } catch (error) {
          if (!isCurrentMutation(task)) return;
          if (isFileCancellation(error)) {
            task.cancelled = true;
            setActionError("删除已取消，未处理的项目将保留。");
            break;
          }
          failed += 1;
          setActionError(fileFailure(error, "删除服务器文件失败，请检查访问权限和连接后重试。", "file_delete_failed"));
        } finally { task.operationId = null; }
      }
    } finally {
      if (isCurrentMutation(task)) {
        setTransferStatus(null);
        setTransferSummary({ completed, failed, total: confirmation.entries.length,
          cancelled: task.cancelled && completed + failed < confirmation.entries.length });
        setSelectedPaths(new Set());
        await refreshDirectory(task.rootPath);
      }
      finishMutation(task);
    }
  }

  async function moveSelectedEntries(targetDirectory: string, paths = remoteDragPathsRef.current ?? []) {
    const visibleByPath = new Map(visibleEntries().map((entry) => [entry.path, entry]));
    const entries = topLevelSelection(paths.flatMap((path) => {
        const entry = visibleByPath.get(path);
        return entry ? [entry] : [];
      }), "remote");
    if (entries.length === 0 || entries.every((entry) => entry.path === targetDirectory) || isMutating) {
      return;
    }
    const task = beginMutation();
    if (!task) return;
    try {
      const destinations = await sftpMoveEntries(profileId, entries.map((entry) => entry.path), targetDirectory);
      if (mounted.current) entries.forEach((entry, index) => {
        const destination = destinations[index];
        if (destination) {
          onFileRenamed(entry.path, destination);
        }
      });
      if (!isCurrentMutation(task)) return;
      setSelectedPaths(new Set(destinations));
      await refreshDirectory(task.rootPath);
    } catch (error) {
      if (isCurrentMutation(task)) setActionError(fileFailure(error, "移动服务器文件失败，请检查目标目录、同名项目和访问权限后重试。", "file_move_failed"));
    } finally {
      if (mutationTaskRef.current === task) remoteDragPathsRef.current = null;
      finishMutation(task);
    }
  }

  function canMoveTo(targetDirectory: string, paths: string[]) {
    if (!targetDirectory || paths.length === 0) {
      return false;
    }
    return paths.every((path) =>
      path !== targetDirectory && !isNestedRemotePath(targetDirectory, path),
    );
  }

  function openContextMenu(event: React.MouseEvent, entry: SftpEntry) {
    event.preventDefault();
    if (event.currentTarget instanceof HTMLElement) contextTriggerRef.current = event.currentTarget;
    if (!selectedPaths.has(entry.path)) {
      setSelectedPaths(new Set([entry.path]));
      setSelectionAnchor(entry.path);
    }
    const panelHeight = panelRef.current?.getBoundingClientRect().height ?? window.innerHeight;
    setContextMenu({ entry, maxHeight: Math.max(80, panelHeight - 16), x: event.clientX, y: event.clientY });
  }

  function setDirectoryAsRoot(path: string) {
    closeContextMenu();
    setSelectedPaths(new Set());
    setSelectionAnchor(null);
    setInlineAction(null);
    void loadRoot(path);
  }

  function beginPointerDrag(event: React.PointerEvent, entry: SftpEntry) {
    if (event.button !== 0 || isMutating) {
      return;
    }
    setActionError(null);
    const paths = selectedPaths.has(entry.path) ? [...selectedPaths] : [entry.path];
    remoteDragPathsRef.current = paths;
    remoteDropTargetRef.current = null;
    setRemoteDropTargetPath(null);
    pointerDragRef.current = {
      active: false,
      name: entry.name,
      path: entry.path,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
  }

  useEffect(() => {
    function clearPointerDrag() {
      pointerDragRef.current = null;
      remoteDragPathsRef.current = null;
      remoteDropTargetRef.current = null;
      setRemoteDropTargetPath(null);
      setPointerDragPreview(null);
    }

    function onPointerMove(event: PointerEvent) {
      const drag = pointerDragRef.current;
      const paths = remoteDragPathsRef.current;
      if (!drag || drag.pointerId !== event.pointerId || !paths?.length) {
        return;
      }
      if (!drag.active) {
        const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
        if (distance < 5) {
          return;
        }
        drag.active = true;
        suppressClickRef.current = true;
        setSelectedPaths(new Set(paths));
        setSelectionAnchor(drag.path);
      }
      event.preventDefault();
      const target = directoryAtClientPoint(event.clientX, event.clientY);
      if (!target || !canMoveTo(target, paths)) {
        remoteDropTargetRef.current = null;
        setRemoteDropTargetPath(null);
      } else {
        remoteDropTargetRef.current = target;
        setRemoteDropTargetPath(target);
      }
      setPointerDragPreview({
        count: paths.length,
        name: drag.name,
        x: event.clientX + 12,
        y: event.clientY + 12,
      });
    }

    function onPointerUp(event: PointerEvent) {
      const drag = pointerDragRef.current;
      const paths = remoteDragPathsRef.current;
      if (!drag || drag.pointerId !== event.pointerId) {
        return;
      }
      const target = remoteDropTargetRef.current;
      const shouldMove = drag.active && paths?.length && target && canMoveTo(target, paths);
      clearPointerDrag();
      if (shouldMove) {
        void moveSelectedEntries(target, paths);
      }
    }

    function onPointerCancel(event: PointerEvent) {
      if (pointerDragRef.current?.pointerId === event.pointerId) {
        clearPointerDrag();
      }
    }

    document.addEventListener("pointermove", onPointerMove, { capture: true, passive: false });
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
    };
  }, [directories, isMutating, rootPath]);

  function consumeSuppressedClick(event: React.MouseEvent) {
    if (!suppressClickRef.current) {
      return false;
    }
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  function renderInlineAction() {
    if (!inlineAction) {
      return null;
    }
    const actionLabel =
      inlineAction.kind === "rename"
        ? "重命名"
        : inlineAction.kind === "createDirectory"
          ? "新建文件夹"
          : "新建文件";
    return (
      <form
        className="remote-file-tree__inline-action"
        onSubmit={(event) => {
          event.preventDefault();
          void submitInlineAction();
        }}
      >
        <span className="remote-file-tree__inline-label">{actionLabel}</span>
        <input
          aria-label={`${actionLabel}名称`}
          disabled={isMutating}
          onChange={(event) => setInlineName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setInlineAction(null);
              setInlineName("");
              setActionError(null);
            }
          }}
          ref={inlineInputRef}
          value={inlineName}
        />
        <button className="remote-file-tree__inline-save" disabled={isMutating} type="submit">确定</button>
        <button
          className="remote-file-tree__inline-cancel"
          disabled={isMutating}
          onClick={() => {
            setInlineAction(null);
            setInlineName("");
            setActionError(null);
          }}
          type="button"
        >
          取消
        </button>
      </form>
    );
  }

  function renderEntries(entries: SftpEntry[], depth: number) {
    return entries.map((entry) => {
      if (!entry.isDir) {
        return (
          <div className="remote-file-tree__entry" key={entry.path}>
            <button
              aria-current={entry.path === activeFilePath ? "page" : undefined}
              className="remote-file-tree__row remote-file-tree__row--file"
              data-active={entry.path === activeFilePath}
              data-selected={selectedPaths.has(entry.path)}
              onClick={(event) => {
                if (consumeSuppressedClick(event)) {
                  return;
                }
                selectEntry(event, entry);
                if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
                  onOpenFile(entry, rootPath);
                }
              }}
              onContextMenu={(event) => openContextMenu(event, entry)}
              onPointerDown={(event) => beginPointerDrag(event, entry)}
              style={{ paddingLeft: `${12 + depth * 16}px` }}
              title={entry.path}
              type="button"
            >
              <span className="remote-file-tree__indent" />
              <FileEntryIcon name={entry.name} symlink={entry.isSymlink} />
              <span className="remote-file-tree__name" title={entry.name}>{entry.name}</span>
            </button>
            <button
              aria-label={`下载 ${entry.name}`}
              className="remote-file-tree__transfer"
              disabled={isTransferring || isMutating}
              onClick={() => void downloadEntry(entry)}
              title="下载"
              type="button"
            >
              <Icon name="download" height="14" width="14" />
            </button>
          </div>
        );
      }

      const state = directories[entry.path];
      const expanded = state?.expanded ?? false;
      return (
        <div className="remote-file-tree__branch" key={entry.path}>
          <div className="remote-file-tree__entry">
            <button
              aria-expanded={expanded}
              className="remote-file-tree__row remote-file-tree__row--directory"
              data-remote-directory={entry.path}
              data-remote-drop-target={(remoteDropTargetPath ?? dropTargetPath) === entry.path}
              data-selected={selectedPaths.has(entry.path)}
              onClick={(event) => {
                if (consumeSuppressedClick(event)) {
                  return;
                }
                selectEntry(event, entry);
                if (!event.metaKey && !event.ctrlKey && !event.shiftKey) void toggleDirectory(entry.path);
              }}
              onContextMenu={(event) => openContextMenu(event, entry)}
              onPointerDown={(event) => beginPointerDrag(event, entry)}
              style={{ paddingLeft: `${12 + depth * 16}px` }}
              title={entry.path}
              type="button"
            >
              <span className="remote-file-tree__chevron" data-expanded={expanded}>
                <Icon name="chevron-right" height="14" width="14" />
              </span>
              <FileEntryIcon directory expanded={expanded} symlink={entry.isSymlink} />
              <span className="remote-file-tree__name">{entry.name}</span>
              {state?.loading ? <span className="remote-file-tree__loading">…</span> : null}
            </button>
            <button
              aria-label={`打包下载 ${entry.name}`}
              className="remote-file-tree__transfer"
              disabled={isTransferring || isMutating}
              onClick={() => void downloadEntry(entry)}
              title="打包下载"
              type="button"
            >
              <Icon name="download" height="14" width="14" />
            </button>
          </div>
          {expanded && state?.entries ? renderEntries(state.entries, depth + 1) : null}
          {expanded && state?.error ? <FileTreeFailure failure={state.error} onRetry={() => void retryDirectory(entry.path)} /> : null}
        </div>
      );
    });
  }

  const root = rootPath ? directories[rootPath] : null;
  const creationParentPath = selectedDirectoryPath();
  const isCreatingInSelectedDirectory = creationParentPath !== rootPath;
  const deleteProgress = transferStatus && mutationTaskRef.current && isCurrentMutation(mutationTaskRef.current) ? transferStatus : null;

  return (
    <aside
      aria-label="远程文件列表"
      className={`remote-file-tree${isDragOver ? " is-drag-over" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
        }
      }}
      ref={panelRef}
    >
      {isDragOver ? (
        <div className="remote-file-tree__dropzone">
          松开鼠标上传到 {dropTargetPath === rootPath ? "当前根目录" : pathName(dropTargetPath ?? "")}
        </div>
      ) : null}
      {pointerDragPreview ? (
        <div
          className="remote-file-tree__drag-preview"
          style={{ left: pointerDragPreview.x, top: pointerDragPreview.y }}
        >
          <Icon name="file" height="14" width="14" />
          <span>{pointerDragPreview.name}</span>
          {pointerDragPreview.count > 1 ? <strong>{pointerDragPreview.count}</strong> : null}
        </div>
      ) : null}
      <div className="remote-file-tree__toolbar">
        <label className="remote-file-tree__path">
          <Icon name="folder" height="15" width="15" />
          <input
            aria-label="文件列表根目录"
            autoFocus={Boolean(initialRootPath)}
            onChange={(event) => setPathInput(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void loadRoot(pathInput);
              }
            }}
            placeholder="输入远程路径后按 Enter"
            value={pathInput}
          />
        </label>
        <button
          aria-label="刷新文件列表"
          className="remote-file-tree__refresh"
          onClick={() => void loadRoot(pathInput)}
          title="刷新"
          type="button"
        >
          <Icon name="refresh" height="15" width="15" />
        </button>
        <button
          aria-label="上传文件到当前根目录"
          className="remote-file-tree__refresh"
          disabled={!rootPath || isTransferring || isMutating}
          onClick={() => void fileTransfers.selectAndUploadFiles(rootPath)}
          title="上传文件"
          type="button"
        >
          <Icon name="upload" height="15" width="15" />
        </button>
        <button
          aria-label={isCreatingInSelectedDirectory ? "在选中文件夹中新建文件夹" : "新建文件夹"}
          className="remote-file-tree__refresh"
          disabled={!rootPath || isMutating}
          onClick={() => beginInlineAction({ kind: "createDirectory", parentPath: creationParentPath })}
          title={isCreatingInSelectedDirectory ? `在 ${pathName(creationParentPath)} 中新建文件夹` : "新建文件夹"}
          type="button"
        >
          <Icon name="folderPlus" height="15" width="15" />
        </button>
        <button
          aria-label={isCreatingInSelectedDirectory ? "在选中文件夹中新建文件" : "新建文件"}
          className="remote-file-tree__refresh"
          disabled={!rootPath || isMutating}
          onClick={() => beginInlineAction({ kind: "createFile", parentPath: creationParentPath })}
          title={isCreatingInSelectedDirectory ? `在 ${pathName(creationParentPath)} 中新建文件` : "新建文件"}
          type="button"
        >
          <Icon name="file" height="15" width="15" />
        </button>
        <button
          aria-label="关闭文件列表"
          className="remote-file-tree__refresh"
          onClick={onClose}
          title="关闭文件列表"
          type="button"
        >
          <Icon name="close" height="15" width="15" />
        </button>
      </div>
      <div className="remote-file-tree__selection-toolbar">
        <span>已选 {selectedPaths.size} 项</span>
        <button
          disabled={selectedPaths.size === 0 || isTransferring || isMutating}
          onClick={() => {
            void downloadEntries(selectedEntries());
          }}
          type="button"
        >
          下载
        </button>
        <button
          disabled={selectedPaths.size === 0 || isMutating}
          onClick={() => void requestDelete(selectedEntries())}
          type="button"
        >
          删除
        </button>
        <button disabled={selectedPaths.size === 0} onClick={() => setSelectedPaths(new Set())} type="button">
          取消选择
        </button>
      </div>
      {deleteProgress || fileTransfers.status ? (
        <FileTransferProgress
          {...(deleteProgress ?? fileTransfers.status!)}
          onCancel={() => {
            if (!deleteProgress) { fileTransfers.cancel(); return; }
            const task = mutationTaskRef.current;
            if (!task || !isCurrentMutation(task)) return;
            task.cancelled = true;
            const operationId = task.operationId;
            if (operationId && !task.cancelling) {
              task.cancelling = true;
              void sftpCancelOperation(operationId).catch((error: unknown) => {
                if (isCurrentMutation(task) && operationId === task.operationId) setActionError(fileFailure(error, "取消请求未完成，请查看删除结果；后续项目不会继续删除。", "file_delete_cancel_failed"));
              }).finally(() => { task.cancelling = false; });
            }
          }}
        />
      ) : null}
      <div className="remote-file-tree__body" ref={treeBodyRef} role="tree">
        {fileTransfers.error ? <FileTreeFailure failure={fileTransfers.error} onDismiss={fileTransfers.clearError} /> : null}
        {actionError ? <FileTreeFailure failure={actionError} onDismiss={() => setActionError(null)} /> : null}
        {transferSummary ? (
          <p className="remote-file-tree__transfer-summary">
            {transferSummary.failed > 0
              ? `删除${transferSummary.cancelled ? "已取消" : "完成"}：${transferSummary.completed}/${transferSummary.total} 成功，${transferSummary.failed} 失败。`
              : `删除${transferSummary.cancelled ? "已取消" : "完成"}：${transferSummary.completed}/${transferSummary.total}。`}
          </p>
        ) : null}
        {fileTransfers.summary && !transferSummary && !transferStatus ? <p className="remote-file-tree__transfer-summary">
          {fileTransfers.summary.cancelled ? "传输已取消" : fileTransfers.summary.stopped ? "传输已停止" : "传输完成"}：{fileTransfers.summary.completed}/{fileTransfers.summary.total}
          {fileTransfers.summary.failed ? `，失败 ${fileTransfers.summary.failed}` : ""}。
        </p> : null}
        {renderInlineAction()}
        {rootLoading ? <p className="remote-file-tree__empty" role="status">正在读取文件列表…</p> : null}
        {rootError ? <FileTreeFailure failure={rootError} onRetry={() => void retryRoot()} /> : null}
        {root?.entries ? (
          <>
            <button
              aria-expanded={root.expanded}
              className="remote-file-tree__row remote-file-tree__row--root"
              data-remote-directory={rootPath}
              data-remote-drop-target={(remoteDropTargetPath ?? dropTargetPath) === rootPath}
              onClick={() => void toggleDirectory(rootPath)}
              title={rootPath}
              type="button"
            >
              <span className="remote-file-tree__chevron" data-expanded={root.expanded}>
                <Icon name="chevron-right" height="14" width="14" />
              </span>
              <FileEntryIcon directory expanded={root.expanded} />
              <span className="remote-file-tree__name">{pathName(rootPath)}</span>
            </button>
            {root.expanded ? renderEntries(root.entries, 1) : null}
          </>
        ) : null}
      </div>
      {contextMenu ? (
        <div
          className="context-menu is-glass-overlay"
          ref={contextMenuRef}
          onClick={(event) => event.stopPropagation()}
          role="menu"
          aria-label="文件操作"
          onKeyDown={(event) => handleMenuNavigation(event, closeContextMenu)}
          style={{ left: contextMenu.x, maxHeight: `${contextMenu.maxHeight}px`, top: contextMenu.y }}
        >
          {!contextMenu.entry.isDir ? (
            <button
              className="context-menu__item"
              onClick={() => {
                const entry = contextMenu.entry;
                closeContextMenu();
                onOpenFile(entry, rootPath);
              }}
              role="menuitem"
              type="button"
            >
              <Icon name="edit" height="15" width="15" />
              <span>打开</span>
            </button>
          ) : null}
          {contextMenu.entry.isDir ? (
            <>
              <button
                className="context-menu__item"
                onClick={() => setDirectoryAsRoot(contextMenu.entry.path)}
                role="menuitem"
                type="button"
              >
                <Icon name="folder" height="15" width="15" />
                <span>设为根目录</span>
              </button>
              <button
                className="context-menu__item"
                onClick={() => beginInlineAction({
                  kind: "createFile",
                  parentPath: contextMenu.entry.path,
                })}
                role="menuitem"
                type="button"
              >
                <Icon name="file" height="15" width="15" />
                <span>新建文件</span>
              </button>
              <button
                className="context-menu__item"
                onClick={() => beginInlineAction({
                  kind: "createDirectory",
                  parentPath: contextMenu.entry.path,
                })}
                role="menuitem"
                type="button"
              >
                <Icon name="folderPlus" height="15" width="15" />
                <span>新建文件夹</span>
              </button>
            </>
          ) : null}
          <button
            className="context-menu__item"
            disabled={isTransferring || isMutating}
            onClick={() => {
              const entry = contextMenu.entry;
              closeContextMenu();
              void downloadEntry(entry);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="download" height="15" width="15" />
            <span>{contextMenu.entry.isDir ? "打包下载" : "下载"}</span>
          </button>
          <button
            className="context-menu__item"
            disabled={isMutating}
            onClick={() => beginInlineAction({
              entry: contextMenu.entry,
              kind: "rename",
              parentPath: parentRemotePath(contextMenu.entry.path),
            })}
            role="menuitem"
            type="button"
          >
            <Icon name="edit" height="15" width="15" />
            <span>重命名</span>
          </button>
          <button
            className="context-menu__item"
            onClick={() => {
              const entry = contextMenu.entry;
              closeContextMenu();
              setPropertiesEntry({ entry, profileId });
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="info" height="15" width="15" />
            <span>属性</span>
          </button>
          <button
            className="context-menu__item context-menu__item--danger"
            disabled={isMutating}
            onClick={() => {
              const entry = contextMenu.entry;
              closeContextMenu();
              void requestDelete([entry]);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="trash" height="15" width="15" />
            <span>删除</span>
          </button>
        </div>
      ) : null}
      {deleteConfirmation ? (
        <Dialog title="确认删除远程文件" busy={isMutating} initialFocusSelector="[data-file-delete-cancel]" onClose={() => setDeleteConfirmation(null)} footer={<>
          <Button data-file-delete-cancel disabled={isMutating} onClick={() => setDeleteConfirmation(null)} variant="ghost">取消</Button>
          <Button disabled={isMutating} onClick={() => void confirmDelete()} variant="danger">{isMutating ? "正在删除…" : "删除"}</Button>
        </>}>
          <p>将删除 {deleteConfirmation.files} 个文件、{deleteConfirmation.directories} 个目录和 {deleteConfirmation.symlinks} 个符号链接。此操作无法恢复。</p>
          {deleteConfirmation.paths.length > 0 ? <pre className="app-dialog__preview">
            {deleteConfirmation.paths.slice(0, 5).join("\n")}{deleteConfirmation.truncated ? "\n…" : ""}
          </pre> : null}
        </Dialog>
      ) : null}
      {propertiesEntry && propertiesEntry.profileId === profileId ? (
        <FilePropertiesDialog
          key={`${propertiesEntry.profileId}:${propertiesEntry.entry.path}`}
          entry={propertiesEntry.entry}
          onClose={() => setPropertiesEntry(current => current === propertiesEntry ? null : current)}
          onSaved={() => void refreshDirectory(parentRemotePath(propertiesEntry.entry.path))}
          profileId={propertiesEntry.profileId}
        />
      ) : null}
    </aside>
  );
}

interface FilePropertiesDialogProps {
  entry: SftpEntry;
  onClose: () => void;
  onSaved: () => void;
  profileId: string;
}

function FilePropertiesDialog({ entry, onClose, onSaved, profileId }: FilePropertiesDialogProps) {
  const { requestConfirmation, confirmationDialog } = useConfirmation();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof sftpFileInfo>> | null>(null);
  const [permissions, setPermissions] = useState("");
  const [error, setError] = useState<FileFailure | string | null>(null);
  const [saving, setSaving] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const mounted = useRef(true);
  const permissionRequest = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setError(null);
    void sftpFileInfo(profileId, entry.path)
      .then((value) => {
        if (!cancelled) {
          setInfo(value);
          setPermissions(value.permissions === null ? "" : (value.permissions & 0o7777).toString(8));
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(fileFailure(reason, "无法读取文件属性，请检查访问权限和连接后重试。", "file_properties_read_failed"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entry.path, profileId, readAttempt]);

  async function savePermissions() {
    if (permissionRequest.current || !info || info.permissions === null) return;
    if (!/^[0-7]{3,4}$/.test(permissions)) {
      setError("请输入 3 或 4 位八进制权限，例如 644 或 0755。");
      return;
    }
    const requestedPermissions = permissions;
    permissionRequest.current = true;
    try {
      if (!await requestConfirmation({ title: "修改文件权限？", message: `确认将“${entry.name}”的权限修改为 ${requestedPermissions}？`, confirmLabel: "修改权限" }) || !mounted.current) return;
      setSaving(true);
      setError(null);
      await sftpSetPermissions(profileId, entry.path, Number.parseInt(requestedPermissions, 8));
      if (mounted.current) { onSaved(); onClose(); }
    } catch (reason) {
      if (mounted.current) setError(fileFailure(reason, "修改权限失败，请检查账号权限和连接后重试。", "file_permissions_save_failed"));
    } finally {
      permissionRequest.current = false;
      if (mounted.current) setSaving(false);
    }
  }


  return (
    <Dialog title="远程文件属性" busy={saving} onClose={onClose} footer={<>
      <Button disabled={saving} onClick={onClose} variant="ghost">关闭</Button>
      <Button disabled={saving || !info || info.permissions === null} onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); void savePermissions(); }} variant="primary">
        {saving ? "正在保存…" : "保存权限"}
      </Button>
    </>}>
      {error ? <FileTreeFailure failure={error} retryLabel="重试读取属性" onRetry={!info ? () => setReadAttempt(value => value + 1) : undefined} /> : null}
      {info ? <>
        <dl className="app-dialog__details">
          {[
            ["路径", info.path], ["类型", info.isSymlink ? "符号链接" : info.isDir ? "目录" : "文件"],
            ["大小", formatSize(info.size)], ["修改时间", info.modified === null ? "不可用" : new Date(info.modified * 1000).toLocaleString()],
            ["属主", `${info.user ?? "不可用"}${info.group ? ` / ${info.group}` : ""}`],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        <label className="field"><span>权限（八进制）</span><input aria-label="八进制权限" disabled={saving || info.permissions === null}
          onChange={(event) => { setPermissions(event.currentTarget.value); setError(null); }} value={permissions} /></label>
        {info.permissions === null ? <p>此服务器未返回 POSIX 权限。</p> : null}
      </> : !error ? <p role="status">正在读取属性…</p> : null}
      {confirmationDialog}
    </Dialog>
  );
}
