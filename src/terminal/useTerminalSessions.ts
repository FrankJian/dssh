import { attachAttentionDetector, hasAttentionDetector, attentionOutput, attentionInput, attentionResize, forgetAttentionDetector, resetAgentAttention } from "./agentAttentionStore";
import { attachCommandOutput, commandOutputTracker, forgetCommandOutput, invalidateCommandOutputs } from "./commandOutputStore";
import { onJumpServerTargetsClosed } from "../services/jumpserverService";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { listDetachedWorkspaces } from "../services/workspaceService";
import { workspaceSessionIds } from "../models/workspace";
import type { SshProfile, TerminalSession, TerminalSize } from "../models";
import { createBacklog, appendToBacklog, readBacklog, type SessionBacklog } from "./sessionBacklog";
import { TerminalOutputStream } from "./terminalOutputStream";
import { LazyTerminalView } from "./LazyTerminalView";
import { OFFLINE_TERMINAL_MODES } from "./terminalRecovery";
import { TerminalCommandActivityTracker, type CommandActivity } from "./commandActivity";
import { TerminalTargetTracker, type JumpServerSftpTarget } from "./terminalTarget";
import { hasTerminalInstance, pruneTerminals, showTerminalOutputPaused, clearTerminalOutputPaused, replaceTerminalOutput } from "./terminalInstances";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "../ui/ToastHost";
import {
  cancelZmodemTransfer,
  closeSshSession,
  cancelReconnect as cancelReconnectCommand,
  listSshSessions,
  onTerminalInputObserved,
  onTerminalTransferPrompt,
  onTerminalTransferConflict,
  onTerminalTransferStatus,
  subscribeTerminalOutput,
  unsubscribeTerminalOutput,
  acknowledgeTerminalOutput,
  reconnectSshSession,
  respondZmodemPrompt,
  respondZmodemConflict,
  resizeSshSession,
  startLocalSession as startLocalSessionCommand,
  startSshSession,
  writeSshSession,
  type TerminalStatusEvent,
  type TerminalTransferStatusEvent,
  type TerminalTransferConflictEvent,
} from "../services/sshSessionService";

export type TerminalOutputListener = (data: string) => void | Promise<void>;

const initialSize: TerminalSize = {
  cols: 100,
  rows: 30,
};

const RECONNECT_ON_INPUT_STATUSES = new Set<TerminalSession["status"]>([
  "disconnected",
  "failed",
]);

function reconnectHint(session: TerminalSession): string {
  return session.kind === "ssh" ? "按任意键重新连接。" : "按任意键重新打开本地终端。";
}

function preloadTerminal() {
  // Mount owns error feedback and retry. Loading never blocks the session.
  void LazyTerminalView.preload().catch(() => {});
}

export function useTerminalSessions(
  initialSessionIds: string[] | undefined,
  onCommandCompleted: (sessionId: string) => void,
  initialRunningSessionIds?: string[],
) {
  const commandCompleted = useEffectEvent(onCommandCompleted);
  const initialSessionIdsRef = useRef(initialSessionIds);
  const initialRunningRef = useRef(initialRunningSessionIds);
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isSessionsLoaded, setIsSessionsLoaded] = useState(false);
  const [terminalTransfers, setTerminalTransfers] = useState<TerminalTransferStatusEvent[]>([]);
  const [terminalConflicts, setTerminalConflicts] = useState<TerminalTransferConflictEvent[]>([]);
  const [commandActivity, setCommandActivity] = useState<ReadonlySet<string>>(() => new Set());
  const [targetAddresses, setTargetAddresses] = useState<Readonly<Record<string, string | null>>>({});
  const [sftpTargets, setSftpTargets] = useState<Readonly<Record<string, JumpServerSftpTarget | undefined>>>({});
  const pendingZmodemPromptsRef = useRef(new Set<string>());
  const terminalSizesRef = useRef(new Map<string, TerminalSize>());
  const manualReconnectsRef = useRef(new Set<string>());
  const activityTrackersRef = useRef(new Map<string, TerminalCommandActivityTracker>());
  const targetTrackersRef = useRef(new Map<string, TerminalTargetTracker>());
  // Status and output now share a channel. Retain status received while a
  // subscription is being attached, before its React session row exists.
  const latestSessionStatusesRef = useRef(new Map<string, Pick<TerminalSession, "status" | "failure">>());

  // Mirror of `sessions` so async callbacks (e.g. reconnect) can read the
  // latest list without becoming stale or churning their identity.
  const sessionsRef = useRef<TerminalSession[]>([]);
  sessionsRef.current = sessions;

  // Raw output per session is the source of truth. It never flows through
  // render state (which can coalesce/drop chunks); instead we keep an
  // accumulated backlog for tab switches and fan out each chunk to the live
  // terminal exactly once through registered listeners.
  const buffersRef = useRef<Map<string, SessionBacklog>>(new Map());
  const listenersRef = useRef<Map<string, Set<TerminalOutputListener>>>(new Map());
  const outputStreamRef = useRef<TerminalOutputStream | null>(null);

  const updateCommandActivity = useCallback((sessionId: string, activity: CommandActivity | null) => {
    if (activity === null) {
      return;
    }
    setCommandActivity((current) => {
      const running = activity === "running";
      if (current.has(sessionId) === running) {
        return current;
      }
      const next = new Set(current);
      if (running) {
        next.add(sessionId);
      } else {
        next.delete(sessionId);
      }
      return next;
    });
  }, []);

  const trackerForSession = useCallback((sessionId: string) => {
    let tracker = activityTrackersRef.current.get(sessionId);
    if (!tracker) {
      tracker = new TerminalCommandActivityTracker();
      activityTrackersRef.current.set(sessionId, tracker);
    }
    return tracker;
  }, []);

  const targetTrackerForSession = useCallback((sessionId: string) => {
    let tracker = targetTrackersRef.current.get(sessionId);
    if (!tracker) {
      tracker = new TerminalTargetTracker();
      targetTrackersRef.current.set(sessionId, tracker);
    }
    return tracker;
  }, []);

  const withLatestStatus = useCallback((session: TerminalSession): TerminalSession => {
    const current = latestSessionStatusesRef.current.get(session.id);
    return current ? { ...session, ...current } : session;
  }, []);

  const pushOutput = useCallback((sessionId: string, data: string) => {
    if (!data) {
      return;
    }
    const activity = trackerForSession(sessionId).observeOutput(data);
    updateCommandActivity(sessionId, activity);
    const tracker = targetTrackerForSession(sessionId);
    const before = tracker.sftpTarget;
    const address = tracker.observeOutput(data);
    if (tracker.sftpTarget !== before) {
      const target = tracker.sftpTarget;
      setSftpTargets((current) => ({ ...current, [sessionId]: target }));
    }
    if (address !== undefined) {
      setTargetAddresses((current) => current[sessionId] === address
        ? current : { ...current, [sessionId]: address });
    }

    let backlog = buffersRef.current.get(sessionId);
    if (!backlog) {
      backlog = createBacklog();
      buffersRef.current.set(sessionId, backlog);
    }
    appendToBacklog(backlog, data);

    const listeners = listenersRef.current.get(sessionId);
    let consumed: Promise<void> | undefined;
    if (listeners?.size === 1) {
      for (const listener of listeners) consumed = listener(data) || undefined;
    } else if (listeners?.size) {
      consumed = Promise.all(Array.from(listeners, listener => listener(data))).then(() => {});
    }
    // Lifecycle messages have no ACK caller. Keep the original rejection for live output.
    void consumed?.catch(() => {});
    return { activity, consumed };
  }, [targetTrackerForSession, trackerForSession, updateCommandActivity]);

  const getBacklog = useCallback((sessionId: string) => {
    const backlog = buffersRef.current.get(sessionId);
    return backlog ? readBacklog(backlog) : "";
  }, []);

  // Terminal instances outlive the components that show them, so nothing else
  // tears them down. Closing and detaching to another window both surface
  // here as a session leaving the list.
  useEffect(() => {
    pruneTerminals(sessions.map((session) => session.id));
  }, [sessions]);

  const subscribeOutput = useCallback(
    (sessionId: string, listener: TerminalOutputListener) => {
      let listeners = listenersRef.current.get(sessionId);
      if (!listeners) {
        listeners = new Set();
        listenersRef.current.set(sessionId, listeners);
      }
      listeners.add(listener);

      return () => {
        const current = listenersRef.current.get(sessionId);
        if (!current) {
          return;
        }
        current.delete(listener);
        if (current.size === 0) {
          listenersRef.current.delete(sessionId);
        }
      };
    },
    [],
  );

  const liveOutputRef = useRef<(event: { sessionId: string; data: string }) => void | Promise<void>>(() => {});
  liveOutputRef.current = (event) => {
    commandOutputTracker(event.sessionId)?.output(event.data);
    attentionOutput(event.sessionId, event.data);
    const pushed = pushOutput(event.sessionId, event.data);
    if (pushed?.activity === "idle") {
      const status = latestSessionStatusesRef.current.get(event.sessionId)?.status;
      if (status === undefined || status === "connected") commandCompleted(event.sessionId);
    }
    return pushed?.consumed;
  };
  const statusOutputRef = useRef<(event: TerminalStatusEvent) => void>(() => {});
  const outputPausedRef = useRef<(sessionId: string) => void>(() => {});
  const outputStream = useCallback(() => {
    outputStreamRef.current ??= new TerminalOutputStream({
      subscribe: subscribeTerminalOutput,
      unsubscribe: unsubscribeTerminalOutput,
      acknowledge: acknowledgeTerminalOutput,
      token: () => crypto.randomUUID(),
    }, (event) => liveOutputRef.current(event), (event) => statusOutputRef.current(event),
      (error) => { invalidateCommandOutputs(); toast(error.message, "error"); }, (sessionId) => outputPausedRef.current(sessionId));
    return outputStreamRef.current;
  }, []);

  const connectOutput = useCallback((sessionId: string, restoreActivity = false, activityHint?: CommandActivity, resetDisplay = false) =>
    outputStream().start(sessionId, async (snapshot) => {
      attachCommandOutput(sessionId, snapshot.data);
      await attachAttentionDetector(sessionId, snapshot.data, terminalSizesRef.current.get(sessionId)).catch(() => {});
      buffersRef.current.set(sessionId, createBacklog(snapshot.data));
      const displayReady = resetDisplay ? replaceTerminalOutput(sessionId, snapshot.data) : undefined;
      const tracker = new TerminalTargetTracker();
      targetTrackersRef.current.set(sessionId, tracker);
      const address = tracker.observeOutput(snapshot.data);
      setTargetAddresses((current) => address === undefined ? current : { ...current, [sessionId]: address });
      setSftpTargets((current) => ({ ...current, [sessionId]: tracker.sftpTarget }));
      const activity = new TerminalCommandActivityTracker();
      activityTrackersRef.current.set(sessionId, activity);
      updateCommandActivity(sessionId, restoreActivity
        ? activity.restoreFromOutput(snapshot.data, activityHint) : activity.observeOutput(snapshot.data));
      const { status, failure } = snapshot.session;
      latestSessionStatusesRef.current.set(sessionId, { status, failure });
      setSessions((previous) => previous.map((session) => session.id === sessionId ? { ...session, status, failure } : session));
      if (RECONNECT_ON_INPUT_STATUSES.has(status) || status === "reconnecting") {
        pushOutput(sessionId, OFFLINE_TERMINAL_MODES);
      }
      await displayReady;
    }), [outputStream, pushOutput, updateCommandActivity]);

  outputPausedRef.current = (sessionId) => {
    commandOutputTracker(sessionId)?.reset();
    resetAgentAttention(sessionId);
    showTerminalOutputPaused(sessionId, async () => {
      await connectOutput(sessionId, true, undefined, true);
      if (!outputStream().isPaused(sessionId)) clearTerminalOutputPaused(sessionId);
    });
  };

  useEffect(() => () => {
    outputStreamRef.current?.stopAll();
    for (const id of buffersRef.current.keys()) { forgetCommandOutput(id); forgetAttentionDetector(id); }
  }, []);

  const connectCreatedOutput = useCallback(async (created: TerminalSession) => {
    try { return await connectOutput(created.id); } catch (error) {
      await closeSshSession(created.id).catch(() => {});
      throw error;
    }
  }, [connectOutput]);

  const startLocalSession = useCallback(async (options?: { activate?: boolean }) => {
    preloadTerminal();
    const startedSession = await startLocalSessionCommand({
      size: initialSize,
    });
    const session = withLatestStatus(await connectCreatedOutput(startedSession));
    setSessions((currentSessions) => [...currentSessions, session]);
    if (options?.activate !== false) setActiveSessionId(session.id);
    return session;
  }, [connectCreatedOutput, withLatestStatus]);

  useEffect(() => {
    let mounted = true;

    void listSshSessions()
      .then(async (allSessions) => {
        if (!mounted) return;
        const initialIds = initialSessionIdsRef.current;
        const detached = initialIds || !allSessions.length ? [] : await listDetachedWorkspaces();
        if (!mounted) return;
        const otherIds = new Set(detached.flatMap(workspaceSessionIds));
        const loadedSessions = allSessions.filter((session) => initialIds ? initialIds.includes(session.id) : !otherIds.has(session.id));
        if (loadedSessions.length) preloadTerminal();

        // Register after the listener is ready; each atomic snapshot is joined
        // with sequenced events even if they arrive before the invoke response.
        const results = await Promise.allSettled(loadedSessions.map((session) => connectOutput(session.id, true,
          initialRunningRef.current === undefined ? undefined : initialRunningRef.current.includes(session.id) ? "running" : "idle")));
        const hydratedSessions = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
        if (!mounted) return;
        if (results.some((result) => result.status === "rejected")) {
          toast("部分终端未能恢复显示，请从连接库重新打开。", "error");
        }

        if (hydratedSessions.length > 0) {
          const currentSessions = hydratedSessions.map(withLatestStatus);
          for (const session of currentSessions) {
            if (RECONNECT_ON_INPUT_STATUSES.has(session.status)) {
              pushOutput(session.id, `${OFFLINE_TERMINAL_MODES}\r\n${reconnectHint(session)}\r\n`);
            }
          }
          setSessions(currentSessions);
          setActiveSessionId(hydratedSessions[0]?.id ?? null);
          return;
        }
        // Do not create a local terminal automatically at startup. A local shell
        // is created only when the user explicitly asks for one.
        setSessions([]);
        setActiveSessionId(null);
      })
      .catch(() => {
        if (mounted) {
          setSessions([]);
          setActiveSessionId(null);
        }
      })
      .finally(() => {
        if (mounted) setIsSessionsLoaded(true);
      });

    return () => {
      mounted = false;
    };
  }, [connectOutput, pushOutput, withLatestStatus]);

  statusOutputRef.current = (event) => {
    if (!outputStreamRef.current?.has(event.sessionId)) return;
    if (event.status !== "connected") commandOutputTracker(event.sessionId)?.reset(event.status === "reconnecting");
    const { status, failure } = event;
    latestSessionStatusesRef.current.set(event.sessionId, { status, failure });
    if (event.status === "reconnecting") {
      const address = targetTrackerForSession(event.sessionId).resetConnection();
      setTargetAddresses((current) => {
        const next = { ...current };
        if (address === undefined) delete next[event.sessionId];
        else next[event.sessionId] = address;
        return next;
      });
      setSftpTargets((current) => ({ ...current, [event.sessionId]: undefined }));
    }
    setSessions((currentSessions) =>
      currentSessions.map((session) =>
        session.id === event.sessionId ? { ...session, status, failure } : session,
      ),
    );
    if (event.status === "connected" && !hasAttentionDetector(event.sessionId)) {
      void attachAttentionDetector(event.sessionId, getBacklog(event.sessionId), terminalSizesRef.current.get(event.sessionId)).catch(() => {});
    }
    if (event.status !== "connected") {
      resetAgentAttention(event.sessionId);
      // Keep the parser and public activity set in sync across transport
      // recovery; otherwise a stale "running" tracker suppresses the next start.
      activityTrackersRef.current.delete(event.sessionId);
      updateCommandActivity(event.sessionId, "idle");
      setTerminalConflicts((current) => current.filter((item) => item.sessionId !== event.sessionId));
    }
    const offline = RECONNECT_ON_INPUT_STATUSES.has(event.status);
    if (offline || event.status === "reconnecting") {
      pushOutput(event.sessionId, OFFLINE_TERMINAL_MODES);
    }
    const session = sessionsRef.current.find((item) => item.id === event.sessionId);
    const message = event.message ?? (event.status === "reconnecting" && session
      ? session.kind === "ssh" ? "正在重新连接…" : "正在重新打开本地终端…"
      : undefined);
    if (message) {
      const color =
        event.status === "reconnecting" ? "33" : event.status === "connected" ? "32" : "31";
      pushOutput(event.sessionId, `\r\n\x1b[${color}m${message}\x1b[0m\r\n`);
    }
    if (session && offline) {
      pushOutput(event.sessionId, `\r\n${reconnectHint(session)}\r\n`);
    }
  };

  useEffect(() => {
    const inputPromise = onTerminalInputObserved((event) => {
      if (!outputStreamRef.current?.has(event.sessionId)) return;
      commandOutputTracker(event.sessionId)?.input(event.data);
      attentionInput(event.sessionId, event.data);
      updateCommandActivity(event.sessionId, trackerForSession(event.sessionId).observeInput(event.data));
      targetTrackerForSession(event.sessionId).observeInput(event.data);
    });

    return () => {
      void inputPromise.then((unlisten) => unlisten());
    };
  }, [targetTrackerForSession, trackerForSession, updateCommandActivity]);

  useEffect(() => {
    const promptPromise = onTerminalTransferPrompt((event) => {
      if (!hasTerminalInstance(event.sessionId) || pendingZmodemPromptsRef.current.has(event.detectionId)) {
        return;
      }
      pendingZmodemPromptsRef.current.add(event.detectionId);
      void (async () => {
        try {
          const picked = event.direction === "upload"
            ? await open({ multiple: true, title: "选择要通过 rz 上传的文件" })
            : await open({ directory: true, multiple: false, title: "选择通过 sz 保存文件的文件夹" });
          const paths = picked === null ? null : Array.isArray(picked) ? picked : [picked];
          await respondZmodemPrompt(event.sessionId, event.detectionId, paths);
        } catch (error) {
          await respondZmodemPrompt(event.sessionId, event.detectionId, null).catch(() => undefined);
          toast(error instanceof Error ? error.message : "无法打开文件选择器。", "error");
        } finally {
          pendingZmodemPromptsRef.current.delete(event.detectionId);
        }
      })();
    });
    const conflictPromise = onTerminalTransferConflict((event) => {
      if (!hasTerminalInstance(event.sessionId)) return;
      setTerminalConflicts((current) => current.some((item) =>
        item.sessionId === event.sessionId && item.detectionId === event.detectionId && item.fileIndex === event.fileIndex,
      ) ? current : [...current, event]);
    });
    const statusPromise = onTerminalTransferStatus((event) => {
      if (!hasTerminalInstance(event.sessionId)) return;
      if (event.state !== "awaitingConflict") {
        setTerminalConflicts((current) => current.filter((item) =>
          item.sessionId !== event.sessionId || item.detectionId !== event.detectionId,
        ));
      }
      setTerminalTransfers((current) => {
        const next = current.filter((item) => item.detectionId !== event.detectionId);
        return [...next, event];
      });
      if (["completed", "cancelled", "failed"].includes(event.state)) {
        window.setTimeout(() => {
          setTerminalTransfers((current) => current.filter((item) => item.detectionId !== event.detectionId));
        }, 5000);
      }
    });
    return () => {
      void promptPromise.then((unlisten) => unlisten());
      void conflictPromise.then((unlisten) => unlisten());
      void statusPromise.then((unlisten) => unlisten());
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId) ?? null,
    [activeSessionId, sessions],
  );

  const startSession = useCallback(async (
    profile: Pick<SshProfile, "id">,
    size: TerminalSize = initialSize,
    options?: { activate?: boolean; waitForInitialResize?: boolean },
  ) => {
    preloadTerminal();
    const startedSession = await startSshSession({
      profileId: profile.id,
      size,
      waitForInitialResize: options?.waitForInitialResize,
    });
    const session = withLatestStatus(await connectCreatedOutput(startedSession));
    setSessions((currentSessions) => [...currentSessions, session]);
    if (options?.activate !== false) setActiveSessionId(session.id);
    return session;
  }, [connectCreatedOutput, withLatestStatus]);

  const attachSession = useCallback(async (session: TerminalSession) => {
    // An existing renderer already has an exact live stream. Resubscribing
    // would replace its backlog without replaying the gap into that renderer.
    if (outputStreamRef.current?.has(session.id) && sessionsRef.current.some((item) => item.id === session.id)) {
      setActiveSessionId(session.id);
      return;
    }
    preloadTerminal();
    const attached = await connectOutput(session.id, true);
    setSessions((previous) => previous.some((item) => item.id === session.id) ? previous : [...previous, withLatestStatus(attached)]);
    setActiveSessionId(session.id);
  }, [connectOutput, withLatestStatus]);

  const reconnectSession = useCallback(async (sessionId: string) => {
    if (manualReconnectsRef.current.has(sessionId)) return;
    manualReconnectsRef.current.add(sessionId);
    commandOutputTracker(sessionId)?.reset(true);
    try {
      await reconnectSshSession(sessionId, terminalSizesRef.current.get(sessionId) ?? initialSize);
    } catch (error) {
      toast(error instanceof Error ? error.message : "终端重连失败，请重试。", "error");
    } finally {
      manualReconnectsRef.current.delete(sessionId);
    }
  }, []);

  const handleTerminalKey = useCallback((sessionId: string, event: KeyboardEvent) => {
    const status = latestSessionStatusesRef.current.get(sessionId)?.status
      ?? sessionsRef.current.find((session) => session.id === sessionId)?.status;
    if (status && RECONNECT_ON_INPUT_STATUSES.has(status)) {
      // Modifier keys can be the start of a workspace shortcut.
      if (!event.repeat && !["Alt", "Control", "Meta", "Shift"].includes(event.key)) {
        void reconnectSession(sessionId);
      }
      return true;
    }
    return status === "exited" || status === "reconnecting" || manualReconnectsRef.current.has(sessionId);
  }, [reconnectSession]);

  const cancelReconnect = useCallback((sessionId: string) => {
    void cancelReconnectCommand(sessionId).catch(() => {
      // Session may have already settled; ignore.
    });
  }, []);

  const cancelTerminalTransfer = useCallback((transfer: TerminalTransferStatusEvent) => {
    if (transfer.state === "awaitingSelection") {
      void respondZmodemPrompt(transfer.sessionId, transfer.detectionId, null).catch(() => undefined);
      return;
    }
    void cancelZmodemTransfer(transfer.sessionId, transfer.detectionId).catch((error: unknown) => {
      toast(error instanceof Error ? error.message : "无法取消文件传输。", "error");
    });
  }, []);

  const resolveTerminalConflict = useCallback(async (conflict: TerminalTransferConflictEvent, overwrite: boolean) => {
    await respondZmodemConflict(conflict.sessionId, conflict.detectionId, overwrite);
    setTerminalConflicts((current) => current.filter((item) => item !== conflict));
  }, []);

  const writeToActiveSession = useCallback(
    async (data: string) => {
      if (!activeSessionId) {
        return;
      }

      commandOutputTracker(activeSessionId)?.input(data);
      updateCommandActivity(activeSessionId, trackerForSession(activeSessionId).observeInput(data));
      targetTrackerForSession(activeSessionId).observeInput(data);
      try { await writeSshSession({ data, sessionId: activeSessionId }); attentionInput(activeSessionId, data); }
      catch (error) { commandOutputTracker(activeSessionId)?.reset(); throw error; }
    },
    [activeSessionId, targetTrackerForSession, trackerForSession, updateCommandActivity],
  );

  // Per-session I/O targets the pane being rendered, including non-active
  // panes in the same terminal tab and sessions in detached workbenches.
  const writeToSession = useCallback(async (sessionId: string, data: string) => {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (!session) {
      return;
    }
    const status = latestSessionStatusesRef.current.get(sessionId)?.status ?? session.status;
    if (RECONNECT_ON_INPUT_STATUSES.has(status) || status === "reconnecting"
      || status === "exited" || status === "disconnecting" || manualReconnectsRef.current.has(sessionId)) return;
    commandOutputTracker(sessionId)?.input(data);
    updateCommandActivity(sessionId, trackerForSession(sessionId).observeInput(data));
    targetTrackerForSession(sessionId).observeInput(data);
    try { await writeSshSession({ data, sessionId }); attentionInput(sessionId, data); }
    catch (error) { commandOutputTracker(sessionId)?.reset(); throw error; }
  }, [targetTrackerForSession, trackerForSession, updateCommandActivity]);

  const resizeSession = useCallback(async (sessionId: string, size: TerminalSize) => {
    terminalSizesRef.current.set(sessionId, size);
    attentionResize(sessionId, size.cols, size.rows);
    await resizeSshSession({ sessionId, size });
  }, []);

  const forgetSession = useCallback((sessionId: string) => {
    outputStreamRef.current?.stop(sessionId);
    forgetCommandOutput(sessionId);
    forgetAttentionDetector(sessionId);
    terminalSizesRef.current.delete(sessionId);
    buffersRef.current.delete(sessionId);
    listenersRef.current.delete(sessionId);
    activityTrackersRef.current.delete(sessionId);
    targetTrackersRef.current.delete(sessionId);
    setSftpTargets((current) => {
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
    setTargetAddresses((current) => {
      if (!(sessionId in current)) return current;
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
    latestSessionStatusesRef.current.delete(sessionId);
    setTerminalConflicts((current) => current.filter((item) => item.sessionId !== sessionId));
    setCommandActivity((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Set(current);
      next.delete(sessionId);
      return next;
    });
    setSessions((currentSessions) => {
      const nextSessions = currentSessions.filter((session) => session.id !== sessionId);
      setActiveSessionId((currentActiveId) =>
        currentActiveId === sessionId ? (nextSessions[0]?.id ?? null) : currentActiveId,
      );
      return nextSessions;
    });
  }, []);

  useEffect(() => {
    const listener = onJumpServerTargetsClosed((ids) => {
      for (const session of sessionsRef.current) {
        if (ids.includes(session.profileId)) forgetSession(session.id);
      }
    });
    return () => { void listener.then((unlisten) => unlisten()); };
  }, [forgetSession]);

  const closeSession = useCallback(async (sessionId: string, cleanupForeground = false, backgroundCleanup = false) => {
    await closeSshSession(sessionId, cleanupForeground, backgroundCleanup);
    forgetSession(sessionId);
  }, [forgetSession]);

  return {
    activeSession,
    activeSessionId,
    cancelReconnect,
    closeSession,
    forgetSession,
    getBacklog,
    isSessionsLoaded,
    reconnectSession,
    handleTerminalKey,
    resizeSession,
    sessions,
    terminalTransfers,
    terminalConflicts,
    cancelTerminalTransfer,
    resolveTerminalConflict,
    commandActivity,
    targetAddresses,
    sftpTargets,
    setActiveSessionId,
    startLocalSession,
    startSession,
    attachSession,
    subscribeOutput,
    writeToActiveSession,
    writeToSession,
  };
}
