import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createSftpOperationId, onSftpTransferProgress, sftpCancelOperation, sftpDownload,
  sftpDownloadDir, sftpUpload, type SftpEntry } from "../services/sftpService";
import { fileFailure, isFileCancellation, type FileFailure } from "./fileFailure";

interface Scope { profileId: string; active: boolean }
interface Task { scope: Scope; cancelled: boolean; operationId: string | null; cancelling: boolean }
interface Status { direction: "download" | "upload"; name: string; transferred: number; total: number | null }
interface Summary { completed: number; failed: number; total: number; cancelled: boolean; stopped: boolean }
interface State { scope: Scope; busy: boolean; status: Status | null; error: FileFailure | null; summary: Summary | null }
const empty = (scope: Scope): State => ({ scope, busy: false, status: null, error: null, summary: null });
const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;

/** One lock covers file selection and every file in the batch. */
export function useFileTreeTransfers({ profileId, disabled, refresh }: {
  profileId: string; disabled: boolean; refresh: (path: string) => Promise<void>;
}) {
  const scope = useMemo<Scope>(() => ({ profileId, active: true }), [profileId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const unavailable = useRef(disabled);
  unavailable.current = disabled;
  const taskRef = useRef<Task | null>(null);
  const [state, setState] = useState(() => empty(scope));
  const owns = useCallback((task: Task) => task.scope.active && currentScope.current === task.scope && taskRef.current === task, []);
  useEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
      // The already submitted RPC belongs to its original connection. Do not
      // start subsequent files or let its completion alter another workspace.
      if (taskRef.current?.scope === scope) taskRef.current.cancelled = true;
    };
  }, [scope]);
  useEffect(() => {
    let disposed = false;
    const unlisten = onSftpTransferProgress(progress => {
      const task = taskRef.current;
      if (disposed || !task || !owns(task) || progress.profileId !== task.scope.profileId
        || progress.operationId !== task.operationId) return;
      setState(previous => previous.status ? { ...previous, status: { ...previous.status,
        name: progress.name, transferred: progress.transferred, total: progress.total } } : previous);
    });
    void unlisten.catch(cause => {
      const task = taskRef.current;
      if (!disposed && task && owns(task)) setState(previous => ({ ...previous,
        error: fileFailure(cause, "无法接收传输进度，请查看传输结果。", "file_transfer_progress_failed") }));
    });
    return () => { disposed = true; void unlisten.then(fn => fn()).catch(() => {}); };
  }, [owns]);

  const begin = useCallback(() => {
    if (unavailable.current || currentScope.current !== scope || !scope.active
      || (taskRef.current && owns(taskRef.current))) return null;
    const task: Task = { scope, cancelled: false, operationId: null, cancelling: false };
    taskRef.current = task;
    setState({ ...empty(scope), busy: true });
    return task;
  }, [scope, owns]);

  const run = useCallback(async <Entry,>(task: Task, entries: Entry[], direction: "upload" | "download",
    prepare: (entry: Entry) => Promise<{ name: string; total: number | null; transfer: (id: string) => Promise<void> } | null>,
    destination?: string) => {
    let completed = 0, failed = 0, started = 0;
    let firstError: FileFailure | null = null;
    try {
      for (const entry of entries) {
        if (task.cancelled || !owns(task)) break;
        let prepared;
        try { prepared = await prepare(entry); }
        catch (cause) {
          failed++;
          firstError ??= fileFailure(cause, "无法选择传输文件或保存位置，请重试。", "file_picker_failed");
          break;
        }
        if (!owns(task) || task.cancelled) break;
        if (!prepared) { task.cancelled = true; break; }
        const operationId = createSftpOperationId(direction);
        task.operationId = operationId;
        started++;
        setState(previous => ({ ...previous, status: { direction, name: prepared.name, transferred: 0, total: prepared.total } }));
        try {
          await prepared.transfer(operationId);
          completed++;
        } catch (cause) {
          if (isFileCancellation(cause)) { task.cancelled = true; break; }
          failed++;
          firstError ??= fileFailure(cause, "文件传输失败，请检查源文件、目标权限和连接后重试。", "file_transfer_failed");
        } finally { task.operationId = null; }
      }
      if (destination && owns(task)) await refresh(destination);
    } catch (cause) {
      firstError ??= fileFailure(cause, "刷新传输目录失败，请手动刷新。", "file_transfer_refresh_failed");
    } finally {
      if (owns(task)) {
        const cancelled = task.cancelled && completed + failed < entries.length;
        setState(previous => ({ ...previous, busy: false, status: null, error: firstError ?? previous.error,
          summary: started ? { completed, failed, total: entries.length, cancelled,
            stopped: firstError !== null && completed + failed < entries.length } : null }));
        taskRef.current = null;
      }
    }
  }, [owns, refresh]);

  const upload = useCallback(async (task: Task, paths: string[], destination: string) => {
    await run(task, paths, "upload", async path => ({ name: nameOf(path), total: null,
      transfer: id => sftpUpload(task.scope.profileId, path, `${destination.replace(/\/+$/, "")}/${nameOf(path)}`, id) }), destination);
  }, [run]);
  const uploadFiles = useCallback(async (paths: string[], destination: string) => {
    if (!paths.length || !destination) return;
    const task = begin(); if (task) await upload(task, [...paths], destination);
  }, [begin, upload]);
  const selectAndUploadFiles = useCallback(async (destination: string) => {
    if (!destination) return;
    const task = begin(); if (!task) return;
    try {
      const paths = await open({ multiple: true, title: "选择要上传的文件" });
      if (paths && owns(task)) { await upload(task, Array.isArray(paths) ? paths : [paths], destination); return; }
    } catch (cause) {
      if (owns(task)) setState(previous => ({ ...previous,
        error: fileFailure(cause, "无法选择上传文件，请重试。", "file_picker_failed") }));
    }
    if (owns(task)) { setState(previous => ({ ...previous, busy: false })); taskRef.current = null; }
  }, [begin, owns, upload]);
  const downloadEntries = useCallback(async (entries: SftpEntry[]) => {
    if (!entries.length) return;
    const task = begin(); if (!task) return;
    await run(task, [...entries], "download", async entry => {
      const destination = await save(entry.isDir ? { defaultPath: `${entry.name}.tar.gz`,
        filters: [{ extensions: ["tar.gz", "tgz"], name: "Gzip 压缩包" }] } : { defaultPath: entry.name });
      if (!destination) return null;
      return { name: entry.isDir ? `${entry.name}.tar.gz` : entry.name, total: entry.isDir ? null : entry.size,
        transfer: (id: string) => entry.isDir ? sftpDownloadDir(task.scope.profileId, entry.path, destination, id)
          : sftpDownload(task.scope.profileId, entry.path, destination, id) };
    });
  }, [begin, run]);
  const cancel = useCallback(() => {
    const task = taskRef.current;
    if (!task || !owns(task)) return;
    task.cancelled = true;
    const operationId = task.operationId;
    if (!operationId || task.cancelling) return;
    task.cancelling = true;
    void sftpCancelOperation(operationId).catch(cause => {
      if (owns(task) && task.operationId === operationId) setState(previous => ({ ...previous,
        error: fileFailure(cause, "取消请求未完成，请查看当前传输结果；后续文件不会继续传输。", "file_transfer_cancel_failed") }));
    }).finally(() => { task.cancelling = false; });
  }, [owns]);
  const reportError = useCallback((cause: unknown, summary: string, code: string) => {
    if (currentScope.current !== scope || !scope.active) return;
    setState(previous => ({ ...(previous.scope === scope ? previous : empty(scope)), error: fileFailure(cause, summary, code) }));
  }, [scope]);
  const visible = state.scope === scope ? state : empty(scope);
  return { ...visible, uploadFiles, selectAndUploadFiles, downloadEntries, cancel, reportError,
    clearError: () => setState(previous => ({ ...previous, error: null })) };
}
