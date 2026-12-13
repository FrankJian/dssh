/** Pure classification and lifecycle. Terminal data never leaves this process. */
export type AgentKind = "claude" | "codex";
export type AttentionKind = "question" | "approval";
export interface AgentPrompt { agent: AgentKind; kind: AttentionKind }

export function classifyAgentNotice(value: string, knownAgent: AgentKind | null = null): AgentPrompt | null {
  // OSC 9;4 is progress, not a notification. Unknown notices and completion
  // messages must not become input requests merely because they use OSC.
  const text = value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 8192);
  const agent = /claude(?: code)?/i.test(text) ? "claude" : /\bcodex\b/i.test(text) ? "codex" : knownAgent;
  if (!agent || /(?:turn|task|agent)[ -]?(?:complete|completed)|任务完成/i.test(text)) return null;
  if (/permission[_ -]prompt|approval[_ -]requested|requires? (?:your )?(?:permission|approval)|需要.*(?:批准|授权)/i.test(text)) return { agent, kind: "approval" };
  if (/elicitation[_ -](?:dialog|url_dialog)|agent[_ -]needs[_ -]input|user[_ -]input[_ -]requested|needs? (?:your )?input|waiting for (?:your |user )?(?:input|answer)|需要.*(?:输入|回答|选择)/i.test(text)) return { agent, kind: "question" };
  return null;
}

function latestAgentHeader(screen: string): { agent: AgentKind; index: number } | null {
  let latest: { agent: AgentKind; index: number } | null = null;
  for (const match of screen.matchAll(/Claude Code|▐▛|▗ ▗\s+▖ ▖|OpenAI Codex|codex>/g)) {
    latest = { agent: /OpenAI Codex|codex>/.test(match[0]) ? "codex" : "claude", index: match.index };
  }
  return latest;
}
/** Claude's AskUserQuestion replaces its banner with this complete panel.
 * Require its selected numbered row, both special actions and final key legend;
 * tool names, a question mark or a generic numbered list are insufficient. */
function isClaudeQuestionPanel(screen: string): boolean {
  return /^\s*[❯›>]\s+\d+\.\s+\S/m.test(screen)
    && /^\s*\d+\.\s+Type something\.\s*$/m.test(screen)
    && /^\s*\d+\.\s+Chat about this\s*$/m.test(screen)
    && /(?:\?|？)/.test(screen)
    && /(?:^|\n)[ \t]*Enter to select[ \t]*·[ \t]*↑\/↓ to navigate[ \t]*·[ \t]*Esc to cancel\s*$/.test(screen);
}
export function agentScreenIdentity(screen: string): AgentKind | null {
  return latestAgentHeader(screen)?.agent ?? (isClaudeQuestionPanel(screen) ? "claude" : null);
}
export function classifyAgentScreen(screen: string, knownAgent: AgentKind | null = null): AgentPrompt | null {
  // Ignore controls from an older UI above the newest CLI header. We inspect
  // only the current viewport, never scrollback or a bare tool name.
  const header = latestAgentHeader(screen);
  const agent = header?.agent ?? (isClaudeQuestionPanel(screen) ? "claude" : knownAgent);
  if (header) screen = screen.slice(header.index);
  if (!agent) return null;
  const footer = /(?:Enter|enter|回车).{0,32}(?:select|confirm|submit|选择|确认|提交)|(?:select|confirm|submit).{0,20}(?:Enter|enter)/.test(screen);
  if (!footer) return null;
  if (/Do you want to (?:proceed|run)|Would you like to run|Allow (?:Claude|Codex)|是否(?:允许|执行|批准)/i.test(screen)
      && /(?:Yes|Allow|允许|同意).{0,80}|(?:No|Deny|拒绝)/i.test(screen)) return { agent, kind: "approval" };
  if (/(?:[❯›>]\s*\S|●\s+\S|\[ \]\s+\S|^\s*[1-9][.)]\s+\S)/m.test(screen)
      && /(?:Esc|esc|Escape|取消)/.test(screen)
      && /\?|？/.test(screen)) return { agent, kind: "question" };
  if (/(?:Type (?:your answer|something)|Enter your (?:answer|response)|输入(?:回答|答案))/.test(screen)) return { agent, kind: "question" };
  return null;
}

/** A bounded streaming control-string decoder, independent of xterm rendering. */
export class AgentNoticeParser {
  private mode: "text" | "escape" | "osc" | "oscEscape" | "discard" | "discardEscape" = "text";
  private body = "";
  private readonly notice: (prompt: AgentPrompt) => void;
  private readonly identity: () => AgentKind | null;
  private readonly ended: () => void;
  private readonly shellPrompt: () => void;
  constructor(notice: (prompt: AgentPrompt) => void, identity: () => AgentKind | null = () => null, ended: () => void = () => {}, shellPrompt: () => void = () => {}) { this.notice = notice; this.identity = identity; this.ended = ended; this.shellPrompt = shellPrompt; }
  reset() { this.mode = "text"; this.body = ""; }
  write(data: string) {
    let offset = 0;
    while (offset < data.length) {
      if (this.mode === "text") {
        const escape = data.indexOf("\x1b", offset);
        if (escape < 0) return;
        offset = escape + 1; this.mode = "escape"; continue;
      }
      if (this.mode === "discard") {
        const bell = data.indexOf("\x07", offset), escape = data.indexOf("\x1b", offset);
        const next = bell < 0 ? escape : escape < 0 ? bell : Math.min(bell, escape);
        if (next < 0) return;
        offset = next;
      }
      const char = data[offset++];
      if (this.mode === "escape") { this.mode = char === "]" ? "osc" : "text"; this.body = ""; continue; }
      if (this.mode === "discard" || this.mode === "discardEscape") {
        if (char === "\x07" || (this.mode === "discardEscape" && char === "\\")) this.reset();
        else this.mode = char === "\x1b" ? "discardEscape" : "discard";
        continue;
      }
      if (char === "\x07" || (this.mode === "oscEscape" && char === "\\")) {
        if (this.body === "133;A") { this.reset(); this.shellPrompt(); continue; }
        const match = /^(?:9;(?![0-9]+;)|777;notify;)([\s\S]*)$/.exec(this.body);
        this.reset();
        if (match && this.identity() && /(?:turn|task|agent)[ -]?(?:complete|completed)|任务完成/i.test(match[1])) this.ended();
        const prompt = match ? classifyAgentNotice(match[1], this.identity()) : null;
        if (prompt) this.notice(prompt);
      } else if (char === "\x1b") this.mode = "oscEscape";
      else {
        if (this.mode === "oscEscape") { this.reset(); continue; }
        if (this.body.length >= 8192) { this.body = ""; this.mode = "discard"; }
        else this.body += char;
      }
    }
  }
}

export class AgentAttentionLatch {
  private waiting = false;
  private submitted = false;
  private absent = false;
  observe(prompt: AgentPrompt | null): boolean {
    if (!prompt) { if (this.waiting) this.absent = true; return false; }
    if (this.waiting && !(this.submitted && this.absent)) return false;
    this.waiting = true; this.submitted = false; this.absent = false;
    return true;
  }
  notice(prompt: AgentPrompt): boolean { if (this.submitted) this.waiting = false; return this.observe(prompt); }
  input(data: string) { if (/[\r\n\x03]/.test(data)) this.submitted = true; }
  end() { this.waiting = false; this.submitted = false; this.absent = false; }
  restore(waiting: boolean) { this.waiting = waiting; this.submitted = false; this.absent = false; }
}
