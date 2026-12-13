import * as headless from "@xterm/headless";
import { AgentAttentionLatch, AgentNoticeParser, agentScreenIdentity, classifyAgentScreen, type AgentKind, type AgentPrompt } from "./agentAttention.ts";
const Terminal = headless.Terminal ?? (headless as unknown as { default: typeof headless }).default.Terminal;
const stripControls = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ");

/** One bounded screen per live PTY. The OSC detector remains usable if the
 * shadow screen falls behind; neither parser can write to the real terminal. */
export class AgentAttentionDetector {
  private readonly screen = new Terminal({ cols: 100, rows: 30, scrollback: 0, allowProposedApi: true });
  private readonly latch = new AgentAttentionLatch();
  private readonly parser: AgentNoticeParser;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queued = 0;
  private disposed = false;
  private replay = false;
  private invalid = false;
  private atShellPrompt = false;
  private identityTail = "";
  private agent: AgentKind | null = null;
  private hadScreenPrompt = false;
  private readonly notify: (prompt: AgentPrompt) => void;
  private readonly ended: () => void;
  constructor(notify: (prompt: AgentPrompt) => void, ended: () => void = () => {}) {
    this.notify = notify;
    this.ended = ended;
    this.parser = new AgentNoticeParser(prompt => {
      if (this.replay) return;
      this.agent = prompt.agent;
      this.atShellPrompt = false;
      if (this.latch.notice(prompt)) this.notify(prompt);
    }, () => this.agent, () => this.end(), () => this.shellPrompt());
  }
  private shellPrompt() {
    this.agent = null;
    this.atShellPrompt = true;
    this.identityTail = "";
    this.hadScreenPrompt = false;
    this.end();
  }
  private end() { if (!this.replay) { this.latch.end(); this.ended(); } }
  private candidate(prompt: AgentPrompt) {
    if (!this.replay && this.latch.observe(prompt)) this.notify(prompt);
  }
  resize(cols: number, rows: number) { this.screen.resize(Math.max(2, Math.min(240, cols)), Math.max(2, Math.min(100, rows))); }
  input(data: string) { this.latch.input(data); }
  async restore(data: string, waiting: boolean) {
    this.replay = true;
    await new Promise<void>(resolve => this.screen.write(data, resolve));
    this.replay = false;
    // A shell boundary forbids recognizing an old CLI header still above the
    // prompt. Only a new header after that boundary may establish identity.
    let afterBoundary: number | undefined;
    for (const match of data.matchAll(/\x1b\]133;A(?:\x07|\x1b\\)/g)) afterBoundary = match.index + match[0].length;
    this.agent = afterBoundary === undefined
      ? agentScreenIdentity(this.text()) : agentScreenIdentity(stripControls(data.slice(afterBoundary)));
    this.atShellPrompt = afterBoundary !== undefined && this.agent === null;
    this.hadScreenPrompt = !this.atShellPrompt && classifyAgentScreen(this.text(), this.agent) !== null;
    this.latch.restore(waiting || this.hadScreenPrompt);
  }
  private text() {
    const buffer = this.screen.buffer.active;
    const lines = [];
    for (let row = 0; row < this.screen.rows; row++) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    return lines.join("\n");
  }
  output(data: string) {
    if (this.disposed) return;
    if (!this.invalid && this.queued + data.length > 65536) {
      this.invalid = true;
      if (this.timer) clearTimeout(this.timer);
      this.hadScreenPrompt = false;
      this.end();
    }
    if (this.atShellPrompt) {
      this.identityTail = (this.identityTail + data).slice(-2048);
      const identity = agentScreenIdentity(stripControls(this.identityTail));
      if (identity) { this.agent = identity; this.atShellPrompt = false; this.identityTail = ""; }
    }
    // Independent, bounded control parsing continues even during a screen gap.
    this.parser.write(data);
    if (this.invalid) return;
    this.queued += data.length;
    this.screen.write(data, () => {
      this.queued -= data.length;
      if (this.disposed || this.invalid) return;
      if (!this.atShellPrompt) this.agent = agentScreenIdentity(this.text()) ?? this.agent;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (this.disposed || this.invalid) return;
        const current = this.atShellPrompt ? null : classifyAgentScreen(this.text(), this.agent);
        if (current) { this.hadScreenPrompt = true; this.candidate(current); }
        else if (this.hadScreenPrompt) { this.hadScreenPrompt = false; this.end(); }
      }, 300);
    });
  }
  dispose() { this.disposed = true; if (this.timer) clearTimeout(this.timer); this.screen.dispose(); }
}
