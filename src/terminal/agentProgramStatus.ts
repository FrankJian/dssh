/** OSC 7501 capability replies contain no data from the requesting program. */
export const programStatusReply = (terminator: string) => `\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth${terminator}`;
export type ProgramState = "idle" | "working" | "done" | "blocked" | "error" | "clear";
export interface AgentProgramStatus { state: ProgramState; agent: "claude" | "codex" | null; kind?: string }
interface RecordState { state: ProgramState; app?: string; kind?: string }

function validText(value: string, encodedLimit: number, decodedLimit: number) {
  if (value.length > encodedLimit || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  try {
    const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return bytes.length <= decodedLimit && !/[\x00-\x1f\x7f-\x9f]/.test(text);
  } catch { return false; }
}

/** Bounded protocol records; only the root represents completion of the CLI turn.
 * Child job completion must not announce that the main agent has finished. */
export class AgentProgramStatusRecords {
  private readonly records = new Map<string, RecordState>();
  clear() { this.records.clear(); }
  report(body: string): AgentProgramStatus | null {
    if (body.length > 4087) return null;
    const pairs = new Map<string, string>();
    for (const pair of body.split(":")) {
      const match = /^\s*([a-z]+)\s*=\s*([A-Za-z0-9_.,+/=-]*)\s*$/.exec(pair);
      if (!match) { if (/^\s*id\s*=/.test(pair)) return null; continue; }
      if (match[1].length > 16) return null;
      pairs.set(match[1], match[2]);
    }
    const state = pairs.get("state") as ProgramState;
    if (!["idle", "working", "done", "blocked", "error", "clear"].includes(state)) return null;
    const id = pairs.get("id") ?? "";
    if (pairs.has("id") && (id.length > 128 || id.split("/").length > 8 || !/^[A-Za-z0-9_.+-]{1,32}(?:\/[A-Za-z0-9_.+-]{1,32})*$/.test(id))) return null;
    if (pairs.has("app") && pairs.get("app")!.length > 32) return null;
    if (pairs.has("msg") && !validText(pairs.get("msg")!, 2732, 2048)) return null;
    if (pairs.has("title") && !validText(pairs.get("title")!, 256, 192)) return null;
    if (state === "clear") {
      for (const key of this.records.keys()) if (!id || key === id || key.startsWith(`${id}/`)) this.records.delete(key);
      return id ? null : { state, agent: null };
    }
    const app = pairs.get("app");
    const record = { state, app: app && /^[A-Za-z0-9_.+-]{1,32}$/.test(app) ? app : undefined, kind: pairs.get("kind") };
    this.records.delete(id);
    this.records.set(id, record);
    if (this.records.size > 64) this.records.delete(this.records.keys().next().value!);
    if (id) return null;
    const agent = record.app === "claude-code" || record.app === "claude" ? "claude" : record.app === "codex" ? "codex" : null;
    return { state, agent, kind: record.kind };
  }
}
