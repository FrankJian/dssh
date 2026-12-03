import { useCallback, useEffect, useRef, useState } from "react";
import { fileFailure, type FileFailure } from "./fileFailure";

interface DirectoryState<Entry> {
  entries: Entry[] | null;
  error: FileFailure | null;
  expanded: boolean;
  loading: boolean;
}
interface TreeState<Entry> {
  identity: string;
  rootPath: string;
  pathInput: string;
  rootError: FileFailure | null;
  rootLoading: boolean;
  retryPath?: string;
  directories: Record<string, DirectoryState<Entry>>;
}
interface TreeOptions<Entry> {
  identity: string;
  initialRootPath?: string;
  home: () => Promise<string>;
  list: (path: string) => Promise<{ path: string; entries: Entry[] }>;
  failureSummary: string;
}
function emptyTree<Entry>(identity: string, pathInput = ""): TreeState<Entry> {
  return { identity, rootPath: "", pathInput, rootError: null, rootLoading: false, directories: {} };
}

/** Root navigation invalidates child requests; individual refreshes are ordered per path. */
export function useFileTreeDirectories<Entry>({ identity, initialRootPath, home, list, failureSummary }: TreeOptions<Entry>) {
  const [state, setState] = useState(() => emptyTree<Entry>(identity, initialRootPath));
  const latestIdentity = useRef(identity);
  latestIdentity.current = identity;
  const snapshot = useRef(state);
  snapshot.current = state;
  const rootVersion = useRef(0);
  const navigationVersion = useRef(0);
  const inputVersion = useRef(0);
  const pendingRoot = useRef<number | null>(null);
  const directorySequence = useRef(0);
  const directoryRequests = useRef(new Map<string, number>());

  const setPathInput = useCallback((value: string) => {
    ++inputVersion.current;
    setState(current => ({ ...(current.identity === identity ? current : emptyTree<Entry>(identity)), pathInput: value }));
  }, [identity]);

  const loadRoot = useCallback(async (requestedPath?: string, navigation = true) => {
    if (latestIdentity.current !== identity) return;
    const version = ++rootVersion.current;
    if (navigation) ++navigationVersion.current;
    const inputAtRequest = inputVersion.current;
    pendingRoot.current = version;
    directoryRequests.current.clear();
    const currentRequest = () => latestIdentity.current === identity && version === rootVersion.current;
    setState(current => {
      const previous = current.identity === identity ? current : emptyTree<Entry>(identity, requestedPath);
      // Cancelled child reads must not leave a permanent spinner after a failed navigation.
      const directories = Object.fromEntries(Object.entries(previous.directories).map(([path, directory]) =>
        [path, directory.loading ? { ...directory, loading: false } : directory]));
      return { ...previous, directories, rootError: null, rootLoading: true, retryPath: requestedPath };
    });
    try {
      const target = requestedPath?.trim() ? requestedPath : await home();
      if (!currentRequest()) return;
      const listing = await list(target);
      if (!currentRequest()) return;
      setState(current => ({
        ...current,
        rootPath: listing.path,
        pathInput: inputAtRequest === inputVersion.current ? listing.path : current.pathInput,
        rootError: null,
        rootLoading: false,
        directories: { [listing.path]: { entries: listing.entries, error: null, expanded: true, loading: false } },
      }));
    } catch (cause) {
      if (currentRequest()) setState(current => ({ ...current, rootLoading: false,
        rootError: fileFailure(cause, failureSummary, "file_tree_root_failed") }));
    } finally {
      if (currentRequest()) pendingRoot.current = null;
    }
  }, [identity, home, list, failureSummary]);

  useEffect(() => {
    void loadRoot(initialRootPath);
    return () => {
      ++rootVersion.current;
      ++navigationVersion.current;
      pendingRoot.current = null;
      directoryRequests.current.clear();
    };
  }, [initialRootPath, loadRoot]);

  const loadDirectory = useCallback(async (path: string, refresh = false) => {
    if (latestIdentity.current !== identity || pendingRoot.current !== null
      || (!refresh && directoryRequests.current.has(path))) return;
    const version = rootVersion.current;
    const request = ++directorySequence.current;
    directoryRequests.current.set(path, request);
    const currentRequest = () => latestIdentity.current === identity && version === rootVersion.current
      && directoryRequests.current.get(path) === request;
    setState(current => ({ ...current, directories: { ...current.directories,
      [path]: { entries: current.directories[path]?.entries ?? null, error: null,
        expanded: refresh ? current.directories[path]?.expanded ?? true : true, loading: true },
    } }));
    try {
      const listing = await list(path);
      if (!currentRequest()) return;
      setState(current => ({ ...current, directories: { ...current.directories,
        [path]: { entries: listing.entries, error: null, expanded: current.directories[path]?.expanded ?? true, loading: false },
      } }));
    } catch (cause) {
      if (currentRequest()) setState(current => ({ ...current, directories: { ...current.directories,
        [path]: { ...current.directories[path], loading: false,
          error: fileFailure(cause, failureSummary, "file_tree_directory_failed") },
      } }));
    } finally {
      if (currentRequest()) directoryRequests.current.delete(path);
    }
  }, [identity, list, failureSummary]);

  const toggleDirectory = useCallback(async (path: string) => {
    const current = snapshot.current.directories[path];
    if (current?.entries || current?.loading) {
      setState(previous => ({ ...previous, directories: { ...previous.directories,
        [path]: { ...previous.directories[path], expanded: !previous.directories[path].expanded },
      } }));
    } else await loadDirectory(path);
  }, [loadDirectory]);

  const refreshDirectory = useCallback(async (path: string) => {
    if (latestIdentity.current !== identity || snapshot.current.identity !== identity || pendingRoot.current !== null) return;
    if (path === snapshot.current.rootPath) await loadRoot(path, false);
    else if (snapshot.current.directories[path]) await loadDirectory(path, true);
  }, [identity, loadRoot, loadDirectory]);

  const current = state.identity === identity ? state : emptyTree<Entry>(identity, initialRootPath);
  const getNavigationVersion = useCallback(() => navigationVersion.current, []);
  return { ...current, setPathInput, loadRoot, toggleDirectory, refreshDirectory, getNavigationVersion,
    retryRoot: () => loadRoot(current.retryPath), retryDirectory: (path: string) => loadDirectory(path, true) };
}
