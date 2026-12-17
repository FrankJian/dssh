import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { AiLocalAgentInstallation } from "../models/ai";
import { listLocalAgents } from "./localAgents";

export function useLocalAgents() {
  const [agents, setAgents] = useState<AiLocalAgentInstallation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setAgents(await listLocalAgents()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法检测本地 Agent。"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void refresh();
    const reload = () => { void refresh(); };
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("ai-local-agents-changed", reload).then((stop) => {
      if (disposed) stop(); else unlisten = stop;
    }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [refresh]);
  return { agents, loading, error, refresh };
}
