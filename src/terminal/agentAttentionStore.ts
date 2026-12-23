import { isTauri } from "@tauri-apps/api/core";
import { attachAgentAttention, updateAgentAttention, replyAgentStatus, type AgentAttentionTarget } from "../services/agentAttentionService";
import { getAgentAttentionPreferences, subscribeAgentAttentionPreferences } from "../settings/agentAttentionStore";
import type { AgentAttentionDetector } from "./agentAttentionDetector";
interface Entry {
  detector: AgentAttentionDetector;
  target: AgentAttentionTarget;
  restoredRequestId?: string;
  syncing: boolean;
  flushing?: Promise<void>;
  nextUpdate: { target: AgentAttentionTarget; desktop: boolean } | null;
}
const entries = new Map<string, Entry>();
const pendingSyncs = new Map<string, Promise<void>>();
const attaching = new Map<string, { chunks: string[]; length: number; overflow: boolean; click?: AgentAttentionTarget }>();
const listeners = new Set<() => void>();
let snapshot: readonly AgentAttentionTarget[] = [];
function publish() { snapshot = [...entries.values()].map(e => e.target).filter(t => t.requestId !== ""); for (const listener of listeners) listener(); }
export const getAgentAttentionSnapshot = () => snapshot;
export function subscribeAgentAttention(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function sync(entry: Entry, desktop = false) {
  if (!isTauri()) return;
  // Keep one in-flight operation plus the latest desired state. Rapid input or
  // redraws must not accumulate an unbounded queue of IPC calls.
  entry.nextUpdate = { target: { ...entry.target }, desktop };
  if (entry.syncing) return;
  entry.syncing = true;
  entry.flushing = (async () => {
    try {
      while (entry.nextUpdate) {
        const update = entry.nextUpdate;
        entry.nextUpdate = null;
        await updateAgentAttention(update.target, update.desktop).catch(() => {});
      }
    } finally { entry.syncing = false; }
  })();
}
export async function attachAttentionDetector(sessionId: string, data: string, size?: { cols: number; rows: number }) {
  forgetAttentionDetector(sessionId);
  const token: { chunks: string[]; length: number; overflow: boolean; click?: AgentAttentionTarget } = { chunks: [], length: 0, overflow: false }; attaching.set(sessionId, token);
  try {
    const [{ AgentAttentionDetector }, target] = await Promise.all([
      import("./agentAttentionDetector"),
      isTauri() ? Promise.resolve(pendingSyncs.get(sessionId)).then(() => attachAgentAttention(sessionId)) : Promise.resolve({ sessionId, generation: 0, requestId: "", pending: false, clicked: false }),
    ]);
    if (attaching.get(sessionId) !== token) return;
    if (token.overflow) { attaching.delete(sessionId); return; }
    const detector = new AgentAttentionDetector(prompt => {
      const entry = entries.get(sessionId);
      const prefs = getAgentAttentionPreferences();
      if (!entry || entry.detector !== detector || !prefs.enabled) return;
      entry.target = { sessionId, generation: entry.target.generation, requestId: crypto.randomUUID(), pending: true, clicked: false, kind: prompt.kind === "completion" ? "completion" : "interaction" };
      publish(); sync(entry, prefs.desktop);
    }, (clearCompletion = false) => {
      const entry = entries.get(sessionId);
      if (!entry || entry.detector !== detector || !entry.target.requestId || (!clearCompletion && entry.target.kind === "completion")) return;
      entry.target = { ...entry.target, pending: false, clicked: false, requestId: "" };
      publish(); sync(entry);
    }, reply => {
      const entry = entries.get(sessionId);
      if (isTauri() && entry?.detector === detector) void replyAgentStatus(entry.target, reply.endsWith("\x07") ? "bell" : "st").catch(() => {});
    });
    if (size) detector.resize(size.cols, size.rows);
    await detector.restore(data, target.requestId !== "", target.requestId !== "" && "kind" in target && target.kind === "completion");
    if (attaching.get(sessionId) !== token) { detector.dispose(); return; }
    attaching.delete(sessionId);
    const click = token.click;
    if (click?.generation === target.generation && click.requestId === target.requestId) target.clicked = true;
    entries.set(sessionId, { detector, target, restoredRequestId: target.requestId, syncing: false, nextUpdate: null });
    for (const chunk of token.chunks) detector.output(chunk);
    publish();
  } catch (error) { if (attaching.get(sessionId) === token) attaching.delete(sessionId); throw error; }
}
export function hasAttentionDetector(sessionId: string) { return entries.has(sessionId) || attaching.has(sessionId); }
export function attentionOutput(sessionId: string, data: string) {
  const pending = attaching.get(sessionId);
  if (pending) { if (pending.length + data.length > 65536) { pending.overflow = true; pending.chunks = []; } else if (!pending.overflow) { pending.chunks.push(data); pending.length += data.length; } return; }
  try { entries.get(sessionId)?.detector.output(data); } catch { resetAgentAttention(sessionId); }
}
export function attentionResize(sessionId: string, cols: number, rows: number) { try { entries.get(sessionId)?.detector.resize(cols, rows); } catch { resetAgentAttention(sessionId); } }
export function attentionInput(sessionId: string, data: string) {
  const entry = entries.get(sessionId); if (!entry || /^\x1b\[[IO]$/.test(data)) return;
  try { entry.detector.input(data); } catch { resetAgentAttention(sessionId); return; }
  if (!entry.target.requestId) return;
  // Arrow keys view/select an answer; only submission/cancellation invalidates
  // an old system notification. None of these inputs create a new request.
  entry.target = { ...entry.target, pending: false, clicked: false, ...(/[\r\n\x03]/.test(data) ? { requestId: "" } : {}) };
  publish(); sync(entry);
}
export function viewAgentAttention(sessionId: string) {
  const entry = entries.get(sessionId); if (!entry?.target.pending && !entry?.target.clicked) return;
  entry.target = { ...entry.target, pending: false, clicked: false }; publish(); sync(entry);
}
export function receiveAgentAttention(target: AgentAttentionTarget) {
  const entry = entries.get(target.sessionId);
  if (!entry) {
    const pending = attaching.get(target.sessionId);
    if (pending && target.clicked) pending.click = target;
    return;
  }
  if ( entry.target.generation !== target.generation || entry.target.requestId !== target.requestId) return;
  // A delayed update must never resurrect an already viewed request.
  if (target.clicked) { entry.target = { ...entry.target, clicked: true }; publish(); }
}
export function forgetAttentionDetector(sessionId: string) {
  attaching.delete(sessionId);
  const entry = entries.get(sessionId);
  if (entry?.syncing && entry.flushing) {
    const flush = entry.flushing;
    pendingSyncs.set(sessionId, flush);
    void flush.finally(() => { if (pendingSyncs.get(sessionId) === flush) pendingSyncs.delete(sessionId); });
  }
  entry?.detector.dispose(); entries.delete(sessionId);
  if (entry) publish();
}
export function resetAgentAttention(sessionId: string) {
  const entry = entries.get(sessionId);
  if (entry) { entry.target = { ...entry.target, requestId: "", pending: false, clicked: false }; sync(entry); }
  forgetAttentionDetector(sessionId);
}
subscribeAgentAttentionPreferences(() => {
  if (getAgentAttentionPreferences().enabled) return;
  for (const entry of entries.values()) { entry.target = { ...entry.target, requestId: "", pending: false, clicked: false }; sync(entry); }
  publish();
});

/** Finish already detected updates before transferring native ownership. */
export async function flushAgentAttention(sessionIds: string[]) {
  await Promise.all(sessionIds.map(async id => {
    const entry = entries.get(id);
    if (entry) await entry.flushing;
  }));
}

/** A transferred waiting request retains its marker without announcing replay. */
export function isRestoredAgentAttention(target: AgentAttentionTarget) {
  return entries.get(target.sessionId)?.restoredRequestId === target.requestId;
}
