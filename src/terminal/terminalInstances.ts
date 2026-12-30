import type { TerminalSize, TerminalSnapshot } from "../models";
import type { TerminalHandle } from "./terminalRegistry";
import { RESTORE_CURSOR } from "./terminalRecovery";

// The session layer can receive snapshots and pause events before any view loads.
/** The session-less welcome terminal shown before anything is connected. */
export const WELCOME_KEY = "\u0000welcome";

export interface RegistryEntry {
  handle: TerminalHandle;
  dispose: () => void;
  transparent: boolean;
  applyCursor: () => void;
  setOutputPaused: (resume: (() => Promise<void>) | null) => void;
  replaceOutput: (data: string) => Promise<void>;
}

export const instances = new Map<string, RegistryEntry>();
export const outputPauses = new Map<string, () => Promise<void>>();

export function showTerminalOutputPaused(sessionId: string, resume: () => Promise<void>) {
  outputPauses.set(sessionId, resume);
  instances.get(sessionId)?.setOutputPaused(resume);
}

export function clearTerminalOutputPaused(sessionId: string) {
  outputPauses.delete(sessionId);
  instances.get(sessionId)?.setOutputPaused(null);
}

export function replaceTerminalOutput(sessionId: string, data: string) {
  return instances.get(sessionId)?.replaceOutput(data) ?? Promise.resolve();
}

// Detached native windows have a separate JS runtime, so their xterm instance
// cannot return with them. The parent consumes this screen state once rather
// than reparsing historical PTY output at a different terminal width.
export const pendingSnapshots = new Map<string, TerminalSnapshot>();

export function restoreTerminalSnapshot(sessionId: string, snapshot: TerminalSnapshot) {
  if (snapshot.data && snapshot.cols > 0 && snapshot.rows > 0) {
    pendingSnapshots.set(sessionId, snapshot);
  }
}

export function serializeTerminal(sessionId: string): TerminalSnapshot | null {
  return instances.get(sessionId)?.handle.serialize() ?? null;
}

export function hasTerminalInstance(sessionId: string): boolean {
  return instances.has(sessionId);
}

export function focusTerminalSession(sessionId: string) {
  instances.get(sessionId)?.handle.focus();
}

/** Restore display locally; never send a reset command to the remote shell. */
export function restoreTerminalCursor(sessionId: string) {
  const entry = instances.get(sessionId);
  if (!entry) return;
  entry.handle.terminal.write(RESTORE_CURSOR, () => {
    entry.applyCursor();
    entry.handle.terminal.refresh(0, entry.handle.terminal.rows - 1);
    entry.handle.focus();
  });
}

export function terminalSize(sessionId: string): TerminalSize | null {
  const terminal = instances.get(sessionId)?.handle.terminal;
  return terminal ? { cols: terminal.cols, rows: terminal.rows } : null;
}

export function releaseTerminal(sessionId: string) {
  outputPauses.delete(sessionId);
  instances.get(sessionId)?.dispose();
  pendingSnapshots.delete(sessionId);
}

/**
 * Release instances whose session no longer exists — closed, reconnected under
 * a new id, or moved to a detached window. Called whenever the session list
 * changes so no path can leave a terminal subscribed to output nobody shows.
 */
export function pruneTerminals(liveSessionIds: Iterable<string>) {
  const live = new Set(liveSessionIds);
  for (const key of outputPauses.keys()) if (!live.has(key)) outputPauses.delete(key);
  for (const key of [...instances.keys()]) {
    if (key !== WELCOME_KEY && !live.has(key)) {
      instances.get(key)?.dispose();
    }
  }
}
