import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onAgentAttention, onExpiredAgentAttention, openAgentAttention, type AgentAttentionTarget } from "../services/agentAttentionService";
import { getAgentAttentionPreferences, subscribeAgentAttentionPreferences } from "../settings/agentAttentionStore";
import { getAgentAttentionSnapshot, isRestoredAgentAttention, receiveAgentAttention, subscribeAgentAttention, viewAgentAttention } from "./agentAttentionStore";
import { toast } from "../ui/ToastHost";
import type { AgentAttentionNotice } from "./AgentAttentionNotices";

export function useAgentAttention({ locked, sessionIds, visibleSessionIds, title, navigate }: {
  locked: boolean;
  sessionIds: string[];
  visibleSessionIds: string[];
  title: (id: string) => string;
  navigate: (id: string) => void;
}) {
  const targets = useSyncExternalStore(subscribeAgentAttention, getAgentAttentionSnapshot);
  const preferences = useSyncExternalStore(subscribeAgentAttentionPreferences, getAgentAttentionPreferences);
  const [foreground, setForeground] = useState(() => document.hasFocus() && document.visibilityState !== "hidden");
  const opening = useRef(new Set<string>());
  const idsKey = JSON.stringify(sessionIds);
  const visibleKey = JSON.stringify(visibleSessionIds);
  const latest = useRef({ locked, enabled: preferences.enabled, sessionIds, navigate });
  latest.current = { locked, enabled: preferences.enabled, sessionIds, navigate };
  async function onOpen(target: AgentAttentionTarget) {
    if (latest.current.locked || !latest.current.enabled || opening.current.has(target.requestId)) return;
    opening.current.add(target.requestId);
    try {
      if (isTauri()) await openAgentAttention(target);
      // Lock/ownership can change while native validation is in flight.
      const state = latest.current;
      if (state.locked || !state.enabled) return;
      const current = getAgentAttentionSnapshot().find(t => t.sessionId === target.sessionId && t.generation === target.generation && t.requestId === target.requestId);
      if (!current || !state.sessionIds.includes(current.sessionId)) throw new Error("该交互提醒已失效。");
      state.navigate(current.sessionId);
      viewAgentAttention(current.sessionId);
    } catch (error) { toast(error instanceof Error ? error.message : "该交互提醒已失效。", "info"); }
    finally { opening.current.delete(target.requestId); }
  }
  const open = useEffectEvent((target: AgentAttentionTarget) => { void onOpen(target); });
  const receive = useEffectEvent((target: AgentAttentionTarget) => { receiveAgentAttention(target); });
  const receiveExpired = useEffectEvent(() => { if (!latest.current.locked && foreground) toast("该交互提醒已失效。", "info"); });
  useEffect(() => {
    let mounted = true;
    let revision = 0;
    const sync = () => {
      const query = ++revision;
      if (document.visibilityState === "hidden" || !document.hasFocus()) setForeground(false);
      if (isTauri()) {
        void Promise.all([getCurrentWindow().isFocused(), getCurrentWindow().isMinimized()])
          .then(([focused, minimized]) => { if (mounted && query === revision) setForeground(focused && !minimized); })
          .catch(() => { if (mounted && query === revision) setForeground(false); });
      } else setForeground(document.hasFocus() && document.visibilityState !== "hidden");
    };
    const blur = () => { ++revision; setForeground(false); };
    const visibility = () => document.visibilityState === "hidden" ? blur() : sync();
    sync();
    window.addEventListener("focus", sync);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    const focus = isTauri() ? getCurrentWindow().onFocusChanged(event => event.payload ? sync() : blur()) : Promise.resolve(() => {});
    const listener = isTauri() ? onAgentAttention(receive) : Promise.resolve(() => {});
    const expired = isTauri() ? onExpiredAgentAttention(receiveExpired) : Promise.resolve(() => {});
    return () => {
      mounted = false; ++revision;
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
      void focus.then(fn => fn()); void listener.then(fn => fn()); void expired.then(fn => fn());
    };
  }, []);
  useEffect(() => {
    if (locked || !preferences.enabled) return;
    for (const target of targets) {
      if (target.clicked) void open(target);
      else if (foreground && visibleSessionIds.includes(target.sessionId)) viewAgentAttention(target.sessionId);
    }
  }, [targets, locked, foreground, preferences.enabled, idsKey, visibleKey]);
  const pending = new Set(preferences.enabled && !locked ? targets.filter(t => t.pending && t.kind !== "completion").map(t => t.sessionId) : []);
  const notices: AgentAttentionNotice[] = preferences.enabled && !locked && foreground
    ? targets.filter(t => t.pending && !isRestoredAgentAttention(t) && !visibleSessionIds.includes(t.sessionId) && sessionIds.includes(t.sessionId)).map(target => ({ target, title: title(target.sessionId) })) : [];
  return { pending, notices, requestIds: targets.map(target => target.requestId), onOpen };
}
