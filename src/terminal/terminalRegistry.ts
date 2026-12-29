import { BackspaceAcceleration } from "./backspaceAcceleration";
import { createTerminalSearchHit } from "./terminalSearchHit";
import { RESTORE_CURSOR } from "./terminalRecovery";
import { getTerminalScrollback, subscribeTerminalScrollback } from "../settings/terminalScrollbackStore";
import { openTerminalLink } from "../services/terminalLinkService";
import { toast } from "../ui/ToastHost";
import type { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import { isAppShortcut, shortcutMatcher, matchesWheelShortcut } from "../app/shortcuts";
import type { TerminalSize, TerminalSnapshot } from "../models";
import {
  clampFontSize,
  COPY_ON_SELECT_DEFAULT,
  DEFAULT_FONT_FAMILY,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_STEP,
  RIGHT_CLICK_DEFAULT,
  clampTerminalLetterSpacing,
  clampTerminalLineHeight,
  TERMINAL_LETTER_SPACING_DEFAULT,
  TERMINAL_LINE_HEIGHT_DEFAULT,
  type RightClickAction,
} from "../settings/settings";
import { isPaneDragging, onPaneDragEnd } from "./paneDrag";
import { getActiveTerminalColors, subscribeTerminalThemeStore } from "../settings/terminalThemeStore";
import { TERMINAL_MINIMUM_CONTRAST_RATIO, toXtermTheme } from "./themes/resolve";
import { getTerminalCursorOptions, getTerminalCursorPreferences, subscribeTerminalCursorPreferences } from "../settings/terminalCursorStore";
import type { TerminalOutputListener } from "./useTerminalSessions";
import { CommandInputTracker, commandCompletionEnabled, commandHistoryClearedEvent, matchingCommands, recordCommand } from "./commandCompletion";
import { completionAreaBounds, placeCompletionMenu, type CompletionBounds } from "./completionPosition";
import { getTerminalAddons } from "./terminalAddonLoader";

/**
 * Live terminal instances, keyed by session.
 *
 * xterm holds state React cannot rebuild: scroll position, selection, and the
 * alt-screen buffer that vim, htop and less draw into. Tying its lifetime to a
 * component means every tab or surface switch throws that away and replays the
 * backlog to approximate it, which is slow and — for alt-screen programs —
 * simply wrong. So an instance lives here, outliving whichever view shows it;
 * a view only borrows it by adopting its host element.
 *
 * Instances are released when the session goes away, not when a view unmounts.
 * The registry is per window: a DOM node cannot move between windows, so a
 * detached workspace builds its own.
 */

/** Props that may change while an instance stays alive. */
export interface TerminalLiveProps {
  onKey?: (event: KeyboardEvent) => boolean;
  onData?: (data: string) => Promise<void> | void;
  onResize?: (size: TerminalSize) => Promise<void> | void;
  onFontSizeChange?: (size: number) => void;
  fontSize?: number;
  fontFamily?: string;
  lineHeight?: number;
  letterSpacing?: number;
  copyOnSelect?: boolean;
  rightClick?: RightClickAction;
  gpuAcceleration?: boolean;
}

/** Everything fixed for the lifetime of one instance. */
export interface TerminalSetup {
  sessionId: string | null;
  transparent: boolean;
  isLocalShell: boolean;
  getBacklog?: (sessionId: string) => string;
  subscribeOutput?: (sessionId: string, listener: TerminalOutputListener) => () => void;
}

export interface TerminalHandle {
  readonly terminal: Terminal;
  update(props: TerminalLiveProps): void;
  attach(container: HTMLElement, focus: boolean): void;
  /** No-op unless `container` is still the mount point, so an unmount that
   *  races a remount elsewhere cannot pull the terminal out of its new home. */
  detach(container: HTMLElement): void;
  focus(): void;
  /** Capture the rendered state before moving a workspace to another window. */
  serialize(): TerminalSnapshot | null;
}

/** The session-less welcome terminal shown before anything is connected. */
const WELCOME_KEY = "\u0000welcome";

const welcomeOutput = ["\x1b[1;34mdssh 终端\x1b[0m", "", "请选择左侧 SSH 配置并连接。", ""];

// xterm 6 records the preedit end on a timer. A keydown immediately after
// compositionend forces a synchronous commit using the previous preedit length.
// Correct only that pending range. xterm still owns the commit and key event.
function syncPendingCompositionEnd(terminal: Terminal) {
  const helper = (terminal as unknown as {
    _core?: { _compositionHelper?: {
      _isSendingComposition?: boolean;
      _isComposing?: boolean;
      _compositionPosition?: { start: number; end: number };
    } };
  })._core?._compositionHelper;
  const range = helper?._compositionPosition;
  if (!helper?._isSendingComposition || helper._isComposing || !range || !terminal.textarea) return;
  range.end = Math.max(range.start, terminal.textarea.value.length);
}

// xterm 6 exposes cursor visibility and the mutable viewport only internally.
function terminalCore(terminal: Terminal) {
  return (terminal as unknown as { _core?: {
    coreService?: { isCursorHidden?: boolean };
    buffers?: { active?: {
      y: number;
      ybase: number;
      ydisp: number;
      lines: { splice(start: number, count: number): void };
    } };
  } })._core;
}

// ConPTY parks a hidden cursor at the lower right after repainting. xterm
// would push the top of the screen into history just to retain empty rows.
// Only discount trailing blanks during the synchronous resize itself.
function fitConpty(terminal: Terminal, fit: () => void) {
  const core = terminalCore(terminal);
  const active = core?.buffers?.active;
  const buffer = terminal.buffer.active;
  const limit = terminal.options.scrollback;
  if (!core?.coreService?.isCursorHidden || !active?.lines?.splice || buffer.type !== "normal"
    || !limit || active.ybase !== buffer.baseY || active.ydisp !== buffer.viewportY
    || buffer.getLine(buffer.length - 1)?.translateToString(true) !== "") {
    fit();
    return;
  }
  // A marker follows reflow of earlier history, including wrapped wide text.
  // Only reclaim rows that came from this screen, never earlier shell output.
  const top = terminal.registerMarker(-buffer.cursorY);
  // Keep a full scrollback from evicting real lines before we can discount
  // the blank footer. This is a temporary xterm capacity, not a preference.
  const reserve = buffer.baseY + terminal.rows > limit;
  try {
    if (reserve) terminal.options.scrollback = limit + terminal.rows;
    fit();
    if (!top || top.isDisposed || buffer.baseY <= top.line) return;
    let end = buffer.length;
    const shift = buffer.baseY - top.line;
    while (end > buffer.length - shift && buffer.getLine(end - 1)?.translateToString(true) === "") end--;
    const blanks = buffer.length - end;
    if (!blanks) return;
    active.lines.splice(end, blanks);
    active.ybase -= blanks;
    active.ydisp = Math.min(active.ydisp, active.ybase);
    active.y = Math.min(active.y + blanks, terminal.rows - 1);
    terminal.refresh(0, terminal.rows - 1);
  } finally {
    if (reserve) terminal.options.scrollback = limit;
    top?.dispose();
  }
}

function findPreeditCaret(terminal: Terminal) {
  if (!terminalCore(terminal)?.coreService?.isCursorHidden) return;
  const buffer = terminal.buffer.active;
  if (buffer.viewportY !== buffer.baseY) return;
  let end = terminal.rows;
  for (let row = terminal.rows - 1; row >= 0; row--) {
    const prefix = buffer.getLine(buffer.baseY + row)?.translateToString(false, 0, 8).trimStart() ?? "";
    if (/^─{3}/.test(prefix)) end = row;
    if (!/^❯\s/.test(prefix)) continue;

    // Include continuation rows, counting a wide glyph as one inverse cell.
    const cell = buffer.getNullCell();
    let caret: { x: number; y: number } | undefined;
    for (let y = row; y < end; y++) {
      const line = buffer.getLine(buffer.baseY + y);
      if (!line) return;
      for (let x = 0; x < terminal.cols; x++) {
        if (!line.getCell(x, cell) || !cell.getWidth() || !cell.isInverse()) continue;
        if (caret) return;
        caret = { x, y };
      }
    }
    return caret;
  }
}

/**
 * Windows local shells run behind ConPTY, which rewrites the screen on resize
 * instead of emitting the reflow a Unix PTY would. xterm needs to be told so it
 * applies the matching wrapping heuristics. SSH sessions are excluded on
 * purpose: their PTY is allocated on the remote host, whatever we run on.
 */
const isWindows = navigator.userAgent.includes("Windows");

// Keep only the original session's renderer during a short round trip.
// Visible panes take precedence over the oldest detached context.
const RENDERER_GRACE_MS = 1500;
const RENDERER_BUDGET = 12;
const gpuRenderers = new Set<WebglAddon>();
const parkedRenderers = new Set<() => void>();

const windowsPtyOptions = isWindows ? ({ backend: "conpty" } as const) : undefined;

/**
 * Focus reports, sent as *input* once a program enables DECSET 1004.
 *
 * ConPTY turns focus reporting on, but PSReadLine cannot parse the sequence and
 * reads its leading ESC as "revert line", so merely clicking away from a local
 * terminal can wipe what the user was typing. A local Windows shell has no use
 * for these, so they stop here. Remote hosts still get them: there they work,
 * and vim/tmux act on them.
 */
const FOCUS_REPORTS = new Set(["\x1b[I", "\x1b[O"]);
// Keep in sync with --terminal-completion-row-height in global.css.
const COMPLETION_ROW_HEIGHT = 28;
const COMPLETION_CHROME_WIDTH = 80; // Row padding, Tab hint and scrollbar allowance.

interface RegistryEntry {
  handle: TerminalHandle;
  dispose: () => void;
  transparent: boolean;
  applyCursor: () => void;
  setOutputPaused: (resume: (() => Promise<void>) | null) => void;
  replaceOutput: (data: string) => Promise<void>;
}

const instances = new Map<string, RegistryEntry>();
const outputPauses = new Map<string, () => Promise<void>>();

subscribeTerminalScrollback(() => {
  const lines = getTerminalScrollback();
  for (const entry of instances.values()) entry.handle.terminal.options.scrollback = lines;
});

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

subscribeTerminalThemeStore(() => {
  const colors = getActiveTerminalColors();
  for (const entry of instances.values()) {
    entry.handle.terminal.options.theme = toXtermTheme(colors, entry.transparent);
  }
});

subscribeTerminalCursorPreferences(() => {
  for (const entry of instances.values()) entry.applyCursor();
});

// Detached native windows have a separate JS runtime, so their xterm instance
// cannot return with them. The parent consumes this screen state once rather
// than reparsing historical PTY output at a different terminal width.
const pendingSnapshots = new Map<string, TerminalSnapshot>();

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

export function acquireTerminal(setup: TerminalSetup): TerminalHandle {
  const key = setup.sessionId ?? WELCOME_KEY;
  const existing = instances.get(key);
  // `allowTransparency` decides the renderer at construction time, so a change
  // of transparency is the one case that still has to rebuild the instance.
  if (existing) {
    if (existing.transparent === setup.transparent) {
      return existing.handle;
    }
    existing.dispose();
  }

  const entry = createInstance(key, setup);
  entry.setOutputPaused(outputPauses.get(key) ?? null);
  instances.set(key, entry);
  return entry.handle;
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

function createInstance(key: string, setup: TerminalSetup): RegistryEntry {
  const { Terminal, FitAddon, SerializeAddon, WebLinksAddon, WebglAddon } = getTerminalAddons();
  const { sessionId, transparent, isLocalShell } = setup;
  const restoredSnapshot = sessionId ? pendingSnapshots.get(sessionId) ?? null : null;
  if (sessionId) {
    pendingSnapshots.delete(sessionId);
  }

  let props: TerminalLiveProps = {};
  let container: HTMLElement | null = null;
  let lastSize: TerminalSize | null = null;
  let webgl: WebglAddon | null = null;
  // A Windows display handoff can leave WebGL unavailable across tab switches.
  // Retry on a later attach or an explicit setting change, never on a timer.
  let gpuRetryAfter = 0;
  let resizeFrame: number | null = null;
  let cursorRestoreTimer: number | null = null;
  let fitDeferred = false;
  let opened = false;
  let replaying = false;
  let replayGeneration = 0;
  let restoringSnapshot = false;
  let unsubscribeOutput: (() => void) | undefined;
  const commandInput = new CommandInputTracker();
  let completionStartColumn: number | null = null;
  let completionStartRow: number | null = null;
  let suggestions: string[] = [];
  let selectedSuggestion: number | null = null;
  let desiredSuggestionWidth = 0;

  // xterm renders into this element, which travels with the instance rather
  // than with whichever view is currently showing it.
  const host = document.createElement("div");
  host.className = "terminal-view__surface";
  const pausedNotice = document.createElement("div");
  pausedNotice.className = "terminal-output-paused";
  pausedNotice.setAttribute("role", "status");
  pausedNotice.hidden = true;
  const pausedText = document.createElement("span");
  pausedText.textContent = "输出过快，显示已暂停，部分输出未显示。任务不会因此停止，仍可按 Ctrl+C。";
  const resumeOutputButton = document.createElement("button");
  resumeOutputButton.type = "button";
  resumeOutputButton.textContent = "清屏并显示最近输出";
  resumeOutputButton.title = "丢弃未显示的积压，清屏后继续。全屏程序可能需要手动刷新。";
  pausedNotice.append(pausedText, resumeOutputButton);
  host.appendChild(pausedNotice);
  function setOutputPaused(resume: (() => Promise<void>) | null) {
    pausedNotice.hidden = resume === null;
    resumeOutputButton.disabled = false;
    resumeOutputButton.onclick = resume ? () => {
      resumeOutputButton.disabled = true;
      void resume().then(() => terminal.focus()).catch((error: unknown) => {
        resumeOutputButton.disabled = false;
        toast(error instanceof Error ? error.message : "恢复输出显示失败。", "error");
      });
    } : null;
  }
  const suggestionMenu = document.createElement("div");
  suggestionMenu.className = "terminal-completion";
  suggestionMenu.setAttribute("role", "listbox");
  suggestionMenu.setAttribute("aria-label", "历史命令补全");
  suggestionMenu.hidden = true;
  const suggestionContent = document.createElement("div");
  suggestionContent.className = "terminal-completion__content";
  suggestionMenu.appendChild(suggestionContent);
  // The workspace's reserved padding lies outside the terminal's clipped
  // canvas. Mount the overlay separately so that padding can actually be used.
  document.body.appendChild(suggestionMenu);

  const terminal = new Terminal({
    // Search tinting uses xterm 6 cell decorations below native selections.
    allowProposedApi: true,
    // Transparency costs a little render performance, so it is only enabled
    // when the terminal is actually translucent or a wallpaper is behind it.
    allowTransparency: transparent,
    convertEol: false,
    ...getTerminalCursorOptions(),
    fontFamily: DEFAULT_FONT_FAMILY,
    fontSize: FONT_SIZE_DEFAULT,
    letterSpacing: TERMINAL_LETTER_SPACING_DEFAULT,
    lineHeight: TERMINAL_LINE_HEIGHT_DEFAULT,
    scrollback: getTerminalScrollback(),
    tabStopWidth: 4,
    minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO,
    // CSS owns the terminal background layer so wallpaper and opacity work
    // consistently with both the DOM and WebGL renderers. xterm only paints
    // text/cursor/selection over that layer while transparency is enabled.
    theme: toXtermTheme(getActiveTerminalColors(), transparent),
    windowsPty: isLocalShell ? windowsPtyOptions : undefined,
  });

  const searchHit = createTerminalSearchHit(terminal);

  // Full-screen terminal applications such as Vim can change DEC cursor
  // modes (blink and style). xterm keeps those modes after the application
  // leaves the alternate screen, so the shell prompt can come back with a
  // permanently visible cursor. Restore the app's cursor defaults only when
  // returning to the normal buffer; the application keeps its own cursor
  // style while it is running in the alternate screen.
  const bufferChangeDisposable = terminal.buffer.onBufferChange((buffer) => {
    searchHit.clear();
    commandInput.reset();
    hideSuggestions();
    if (buffer.type !== "normal") {
      delete host.dataset.cursorStyle;
      syncRenderer();
      return;
    }
    if (cursorRestoreTimer !== null) {
      window.clearTimeout(cursorRestoreTimer);
    }
    cursorRestoreTimer = window.setTimeout(() => {
      cursorRestoreTimer = null;
      if (terminal.buffer.active.type !== "normal") {
        return;
      }
      applyCursor();
    }, 0);
  });
  const fitAddon = new FitAddon();
  const serializeAddon = new SerializeAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(serializeAddon);

  function writeReplay(data: string, done: () => void = () => {}) {
    const generation = ++replayGeneration;
    replaying = true;
    return new Promise<void>((resolve, reject) => {
      try {
        terminal.write(data, () => {
          if (generation === replayGeneration) replaying = false;
          done();
          resolve();
        });
      } catch (error) {
        if (generation === replayGeneration) replaying = false;
        reject(error);
      }
    });
  }
  const activateLink = (event: MouseEvent, uri: string) => {
    event.preventDefault();
    if (!event.ctrlKey) {
      return;
    }
    void openTerminalLink(uri).catch((error: Error) => toast(error.message, "error"));
  };
  terminal.options.linkHandler = { activate: activateLink };
  terminal.loadAddon(new WebLinksAddon(activateLink));
  // The serializer restores wrapped rows accurately only at the dimensions it
  // captured. Do this before xterm creates its DOM and before the first fit.
  if (restoredSnapshot) {
    terminal.resize(restoredSnapshot.cols, restoredSnapshot.rows);
  }

  function adjustFontSize(delta: number) {
    const current = clampFontSize(props.fontSize ?? FONT_SIZE_DEFAULT);
    const next = clampFontSize(current + delta);
    if (next !== current) {
      props.onFontSizeChange?.(next);
    }
  }

  const suppressFocusReports = isWindows && isLocalShell;

  function visibleCursorLine(): string {
    const buffer = terminal.buffer.active;
    return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? "";
  }

  function renderedCommand(): string | undefined {
    if (completionStartRow === null || completionStartColumn === null) return undefined;
    const buffer = terminal.buffer.active;
    let endRow = buffer.baseY + buffer.cursorY;
    // Enter submits the whole edited line even when the cursor is in its middle.
    while (endRow - completionStartRow < 20 && buffer.getLine(endRow + 1)?.isWrapped) endRow += 1;
    if (endRow < completionStartRow || endRow - completionStartRow > 20) return undefined;
    const lines: string[] = [];
    for (let row = completionStartRow; row <= endRow; row += 1) {
      lines.push(buffer.getLine(row)?.translateToString(false,
        row === completionStartRow ? completionStartColumn : 0) ?? "");
    }
    return lines.join("").trimEnd();
  }

  let suggestionFrame: number | null = null;
  function hideSuggestions() {
    if (suggestionFrame !== null) {
      cancelAnimationFrame(suggestionFrame);
      suggestionFrame = null;
    }
    if (suggestionMenu.hidden) return;
    suggestions = [];
    selectedSuggestion = null;
    suggestionMenu.hidden = true;
    suggestionContent.replaceChildren();
    suggestionContent.style.height = "0px";
    suggestionContent.style.width = "";
    suggestionMenu.scrollTop = 0;
  }

  let measureContext: CanvasRenderingContext2D | null | undefined;
  function measureSuggestionWidth() {
    // Size the popup to the first page. Later long commands can scroll
    // horizontally without making a short prefix measure the entire history.
    if (measureContext === undefined) measureContext = document.createElement("canvas").getContext("2d");
    if (measureContext) measureContext.font = window.getComputedStyle(suggestionMenu).font;
    let width = 0;
    for (const command of suggestions.slice(0, 6)) {
      width = Math.max(width, measureContext?.measureText(command).width ?? command.length * 8);
    }
    return Math.max(240, Math.ceil(width) + COMPLETION_CHROME_WIDTH);
  }

  function positionSuggestions() {
    if (suggestionMenu.hidden) return;
    const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!screen) return;

    const screenRect = screen.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    if (!host.isConnected || !hostRect.width || !hostRect.height) {
      hideSuggestions();
      return;
    }
    const cellWidth = screenRect.width / terminal.cols;
    const cellHeight = screenRect.height / terminal.rows;
    if (!cellWidth || !cellHeight) return;

    const viewport = window.visualViewport;
    const pane = host.closest<HTMLElement>(".terminal-view") ?? host;
    const workspace = host.closest<HTMLElement>(".terminal-workspace, .pane-workspace") ?? pane;
    const workspaceStyle = window.getComputedStyle(workspace);
    const area = completionAreaBounds(
      pane.getBoundingClientRect(),
      workspace.getBoundingClientRect(),
      Number.parseFloat(workspaceStyle.paddingRight) || 0,
      Number.parseFloat(workspaceStyle.paddingBottom) || 0,
    );
    const bounds: CompletionBounds = {
      left: Math.max(area.left, viewport?.offsetLeft ?? 0),
      top: Math.max(area.top, viewport?.offsetTop ?? 0),
      right: Math.min(area.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth)),
      bottom: Math.min(area.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight)),
    };
    for (let ancestor = workspace.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = window.getComputedStyle(ancestor);
      const rect = ancestor.getBoundingClientRect();
      const clipLeft = rect.left + ancestor.clientLeft;
      const clipTop = rect.top + ancestor.clientTop;
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX)) {
        bounds.left = Math.max(bounds.left, clipLeft);
        bounds.right = Math.min(bounds.right, clipLeft + ancestor.clientWidth);
      }
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY)) {
        bounds.top = Math.max(bounds.top, clipTop);
        bounds.bottom = Math.min(bounds.bottom, clipTop + ancestor.clientHeight);
      }
    }

    const column = completionStartColumn ?? terminal.buffer.active.cursorX;
    const rowTop = screenRect.top + terminal.buffer.active.cursorY * cellHeight;
    const placement = placeCompletionMenu(
      bounds,
      screenRect.left + column * cellWidth,
      rowTop,
      rowTop + cellHeight,
      desiredSuggestionWidth,
      suggestions.length,
      COMPLETION_ROW_HEIGHT,
      desiredSuggestionWidth > bounds.right - bounds.left - 8 ? 8 : 0,
    );
    if (!placement) {
      hideSuggestions();
      return;
    }
    suggestionMenu.style.maxWidth = `${placement.width}px`;
    suggestionMenu.style.maxHeight = `${placement.height}px`;
    suggestionMenu.style.left = `${placement.left}px`;
    suggestionMenu.style.top = `${placement.top}px`;
    revealSelectedSuggestion();
  }

  function acceptSuggestion(index: number) {
    const command = suggestions[index];
    if (!command || !commandInput.atPrompt || !command.startsWith(commandInput.line)) return;
    const suffix = command.slice(commandInput.line.length);
    hideSuggestions();
    commandInput.line = command;
    void Promise.resolve(props.onData?.(suffix)).catch((error: unknown) => {
      console.error("终端补全写入失败", key, error);
      commandInput.reset();
    });
    terminal.focus();
  }

  function renderSuggestionItems() {
    if (suggestionMenu.hidden) return;
    const first = Math.max(0, Math.floor(suggestionMenu.scrollTop / COMPLETION_ROW_HEIGHT) - 1);
    const visibleCount = Math.ceil(suggestionMenu.clientHeight / COMPLETION_ROW_HEIGHT) + 3;
    const items: HTMLButtonElement[] = [];
    for (let index = first; index < Math.min(suggestions.length, first + visibleCount); index += 1) {
      const command = suggestions[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "terminal-completion__item";
      button.style.top = `${index * COMPLETION_ROW_HEIGHT}px`;
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(index === selectedSuggestion));
      button.setAttribute("aria-posinset", String(index + 1));
      button.setAttribute("aria-setsize", String(suggestions.length));
      const text = document.createElement("span");
      text.className = "terminal-completion__command";
      const match = document.createElement("span");
      match.className = "terminal-completion__match";
      match.textContent = command.slice(0, commandInput.line.length);
      text.append(match, document.createTextNode(command.slice(commandInput.line.length)));
      const hint = document.createElement("span");
      hint.className = "terminal-completion__key";
      hint.setAttribute("aria-hidden", "true");
      hint.textContent = "Tab";
      button.append(text, hint);
      button.title = command;
      button.addEventListener("pointerdown", (event) => event.preventDefault());
      button.addEventListener("click", () => acceptSuggestion(index));
      items.push(button);
    }
    suggestionContent.replaceChildren(...items);
  }

  function revealSelectedSuggestion() {
    if (selectedSuggestion === null) {
      renderSuggestionItems();
      return;
    }
    const top = selectedSuggestion * COMPLETION_ROW_HEIGHT;
    const bottom = top + COMPLETION_ROW_HEIGHT;
    const viewTop = suggestionMenu.scrollTop;
    const viewBottom = viewTop + suggestionMenu.clientHeight - 4;
    if (top < viewTop) suggestionMenu.scrollTop = top;
    else if (bottom > viewBottom) suggestionMenu.scrollTop += bottom - viewBottom;
    renderSuggestionItems();
  }

  function renderSuggestions() {
    suggestions = commandInput.canSuggest && terminal.buffer.active.type === "normal"
      ? matchingCommands(commandInput.line) : [];
    if (!suggestions.length) {
      hideSuggestions();
      return;
    }
    // Keep Tab available for shell completion until the user explicitly picks
    // a history entry with an arrow key or the pointer.
    selectedSuggestion = null;
    suggestionMenu.hidden = false;
    desiredSuggestionWidth = measureSuggestionWidth();
    suggestionMenu.style.width = `${desiredSuggestionWidth}px`;
    suggestionContent.style.width = `${Math.max(0, desiredSuggestionWidth - 14)}px`;
    suggestionContent.style.height = `${suggestions.length * COMPLETION_ROW_HEIGHT}px`;
    suggestionMenu.scrollTop = 0;
    suggestionMenu.scrollLeft = 0;
    positionSuggestions();
  }

  function scheduleSuggestions() {
    // Retire stale clickable entries immediately. Match and lay out only the
    // final prefix of a burst, after dispatching the individual keystrokes.
    if (!suggestionMenu.hidden) hideSuggestions();
    if (!commandInput.canSuggest || !commandInput.line) {
      hideSuggestions();
      return;
    }
    if (suggestionFrame !== null) return;
    suggestionFrame = requestAnimationFrame(() => {
      suggestionFrame = null;
      renderSuggestions();
    });
  }

  const scrollDisposable = terminal.onScroll(() => {
    if (suggestionMenu.hidden && suggestionFrame === null) return;
    const buffer = terminal.buffer.active;
    if (buffer.viewportY !== buffer.baseY) hideSuggestions();
  });
  suggestionMenu.addEventListener("scroll", renderSuggestionItems);
  const onWindowScroll = (event: Event) => {
    if (event.target !== suggestionMenu) positionSuggestions();
  };
  window.addEventListener("scroll", onWindowScroll, true);
  window.addEventListener("resize", onWindowResize);

  const onCompletionSettingChange = () => {
    if (!commandCompletionEnabled()) {
      commandInput.reset();
      hideSuggestions();
    } else {
      if (!suggestionMenu.hidden) renderSuggestions();
    }
  };
  window.addEventListener("dssh:command-completion-settings", onCompletionSettingChange);
  window.addEventListener("storage", onCompletionSettingChange);
  const onHistoryCleared = () => {
    hideSuggestions();
  };
  window.addEventListener(commandHistoryClearedEvent, onHistoryCleared);

  function handleTerminalData(data: string) {
    // Some IMEs complete a cancelled composition with an empty data event.
    if (!data) return;
    // Parser-generated query replies must stay suppressed during history
    // replay; an actual Ctrl+C must remain available even while it catches up.
    if ((replaying && data !== "\x03") || (suppressFocusReports && FOCUS_REPORTS.has(data))) {
      return;
    }
    searchHit.input(data);
    if (sessionId && commandCompletionEnabled() && terminal.buffer.active.type === "normal") {
      const startsLine = !commandInput.atPrompt;
      const startColumn = terminal.buffer.active.cursorX;
      const startRow = terminal.buffer.active.baseY + terminal.buffer.active.cursorY;
      // Only submission needs the potentially multi-row echoed command.
      const echoed = /[\r\n]/.test(data) ? renderedCommand() : undefined;
      const command = commandInput.observe(data, visibleCursorLine(), echoed);
      if (startsLine && commandInput.atPrompt) {
        completionStartColumn = startColumn;
        completionStartRow = startRow;
      }
      if (command) {
        recordCommand(command);
      }
      if (!commandInput.atPrompt) {
        completionStartColumn = null;
        completionStartRow = null;
      }
      scheduleSuggestions();
    } else {
      commandInput.reset();
      hideSuggestions();
    }
    // Dropping keystrokes silently is what made this class of bug so hard to
    // see; a failed write must at least leave a trace.
    void Promise.resolve(props.onData?.(data)).catch((error: unknown) => {
      console.error("终端输入写入失败", key, error);
      if (data.includes("\x03")) {
        toast("中断请求发送失败，请检查连接后重试。", "error");
      }
    });
    if (!sessionId) {
      terminal.write(data === "\r" ? "\r\n$ " : data);
    }
  }
  const dataDisposable = terminal.onData(handleTerminalData);

  const backspaceAcceleration = new BackspaceAcceleration();
  const resetBackspaceAcceleration = () => backspaceAcceleration.reset();
  const releaseBackspace = (event: KeyboardEvent) => {
    if (event.key === "Backspace") resetBackspaceAcceleration();
  };
  host.addEventListener("focusout", resetBackspaceAcceleration);
  host.addEventListener("compositionstart", resetBackspaceAcceleration);
  window.addEventListener("blur", resetBackspaceAcceleration);
  window.addEventListener("keyup", releaseBackspace);

  terminal.attachCustomKeyEventHandler((event) => {
    const deleteCount = backspaceAcceleration.count(event, !replaying && terminal.buffer.active.type === "normal");
    if (event.type !== "keydown") return true;
    // Some IMEs keep the physical key code for candidate navigation. xterm
    // treats a non-229 key as the end of composition and sends it to the PTY.
    // Leave those keys to the native IME without cancelling browser handling.
    if (event.keyCode === 229) return true;
    if (event.isComposing) return false;
    syncPendingCompositionEnd(terminal);

    // Shortcuts owned by the app window (e.g. the ⌘K/Ctrl+K palette) must not
    // be consumed here: xterm would call stopPropagation() and the global
    // listener would never fire. Returning false makes xterm skip the key.
    const matches = shortcutMatcher(event);
    if (isAppShortcut(event, matches)) {
      return false;
    }

    if (props.onKey?.(event)) {
      resetBackspaceAcceleration();
      event.preventDefault();
      event.stopPropagation();
      commandInput.reset();
      hideSuggestions();
      return false;
    }

    if (deleteCount > 1) {
      event.preventDefault();
      event.stopPropagation();
      handleTerminalData("\x7f".repeat(deleteCount));
      return false;
    }

    if (suggestionFrame !== null && ["ArrowDown", "ArrowUp", "Escape"].includes(event.key)) {
      cancelAnimationFrame(suggestionFrame);
      suggestionFrame = null;
      renderSuggestions();
    }
    if (!suggestionMenu.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (selectedSuggestion === null) {
        selectedSuggestion = event.key === "ArrowDown" ? 0 : suggestions.length - 1;
      } else {
        selectedSuggestion = (selectedSuggestion + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length;
      }
      revealSelectedSuggestion();
      return false;
    }
    if (!suggestionMenu.hidden && selectedSuggestion !== null && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      acceptSuggestion(selectedSuggestion);
      return false;
    }
    if (!suggestionMenu.hidden && event.key === "Escape") {
      event.preventDefault();
      hideSuggestions();
      return false;
    }
    if (commandInput.atPrompt && ["ArrowLeft", "ArrowRight", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) {
      commandInput.invalidateLine();
      hideSuggestions();
    }

    if (matches("increaseTerminalFont")) {
      event.preventDefault();
      adjustFontSize(FONT_SIZE_STEP);
      return false;
    }
    if (matches("decreaseTerminalFont")) {
      event.preventDefault();
      adjustFontSize(-FONT_SIZE_STEP);
      return false;
    }
    if (matches("resetTerminalFont")) {
      event.preventDefault();
      props.onFontSizeChange?.(FONT_SIZE_DEFAULT);
      return false;
    }

    // Copy only when there is a selection; otherwise let the key through so
    // Ctrl+C still sends SIGINT (on Windows/Linux) instead of being swallowed.
    if (matches("copyTerminalSelection")) {
      const selection = terminal.getSelection();
      if (selection) {
        event.preventDefault();
        void navigator.clipboard?.writeText(selection).catch(() => {
          toast("复制失败，请检查剪贴板权限。", "error");
        });
        // Release the copy gesture. Otherwise every subsequent Ctrl+C copies
        // the same selection forever instead of interrupting a running command.
        terminal.clearSelection();
        return false;
      }
    }

    if (matches("pasteTerminalClipboard")) {
      // Let the WebView dispatch its native `paste` event. Reading through
      // navigator.clipboard here makes macOS WebKit show a Paste permission
      // affordance; the capture handler below receives the same data without
      // that prompt and writes it exactly once.
      return false;
    }

    return true;
  });

  const selectionDisposable = terminal.onSelectionChange(() => {
    if (!(props.copyOnSelect ?? COPY_ON_SELECT_DEFAULT)) {
      return;
    }
    const selection = terminal.getSelection();
    if (selection) {
      void navigator.clipboard?.writeText(selection).catch(() => {});
    }
  });

  function fit() {
    // A detached or hidden host has no layout box. Fitting against it would
    // derive a nonsense geometry and push it to the PTY, so the remote would
    // redraw at the wrong size the moment the terminal is shown again.
    if (!host.isConnected || host.clientWidth === 0 || host.clientHeight === 0) {
      return;
    }

    if (isWindows && isLocalShell) fitConpty(terminal, fitGrid);
    else fitGrid();

    const nextSize = { cols: terminal.cols, rows: terminal.rows };
    // Pixel-sized inset changes can move the overlay without changing rows
    // or columns, so placement must update even when no PTY resize is needed.
    positionSuggestions();
    if (lastSize?.cols === nextSize.cols && lastSize.rows === nextSize.rows) {
      return;
    }

    lastSize = nextSize;
    void Promise.resolve(props.onResize?.(nextSize)).catch(() => {});
  }

  function fitGrid() {
    fitAddon.fit();

    // FitAddon derives the row count from the cell height xterm reports, which
    // can be a fraction of a pixel shorter than the height the renderer really
    // paints. Once that difference adds up past the container, the last row is
    // sliced in half by `overflow: hidden`. Give the row back instead of
    // showing a partial line of text.
    const element = terminal.element;
    const screen = element?.querySelector<HTMLElement>(".xterm-screen");
    if (element && screen && terminal.rows > 1 && screen.offsetHeight > element.clientHeight) {
      terminal.resize(terminal.cols, terminal.rows - 1);
    }
  }

  function scheduleFit() {
    if (!container || restoringSnapshot || resizeFrame !== null) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      // A divider drag resizes every pane on every frame. Those intermediate
      // sizes are never read, and fitting reflows the whole buffer, so hold off
      // until the drag settles and fit once against the size the user chose.
      if (isPaneDragging()) {
        fitDeferred = true;
        return;
      }
      fit();
    });
  }

  // Moving between displays can change xterm's cell metrics without changing
  // the CSS size of the host. Re-arm the query for the new pixel ratio.
  let resolution: MediaQueryList | undefined;
  let pixelRatio = window.devicePixelRatio;
  function onWindowResize() {
    // ResizeObserver handles actual pane dimensions. A window event can
    // otherwise trigger an extra synchronous measurement on every split.
    if (!container) return;
    if (pixelRatio !== window.devicePixelRatio) onResolutionChange();
    else if (!suggestionMenu.hidden) scheduleFit();
  }
  function watchResolution() {
    pixelRatio = window.devicePixelRatio;
    resolution?.removeEventListener("change", onResolutionChange);
    resolution = window.matchMedia(`(resolution: ${pixelRatio}dppx)`);
    resolution.addEventListener("change", onResolutionChange);
  }
  function onResolutionChange() {
    watchResolution();
    scheduleFit();
  }

  const resizeObserver = new ResizeObserver(scheduleFit);
  resizeObserver.observe(host);
  const unsubscribeDragEnd = onPaneDragEnd(() => {
    if (!fitDeferred) {
      return;
    }
    fitDeferred = false;
    fit();
  });

  // xterm consumes wheel events when it can scroll in that direction or
  // report mouse input. Intercept zoom before the viewport sees the event.
  let wheelFrame: number | null = null;
  let wheelTimer: number | null = null;
  let pendingSize = FONT_SIZE_DEFAULT;
  function commitWheel() {
    wheelFrame = null;
    wheelTimer = null;
    if (pendingSize !== (props.fontSize ?? FONT_SIZE_DEFAULT)) {
      props.onFontSizeChange?.(pendingSize);
    }
  }
  function handleWheel(event: WheelEvent) {
    if (!event.deltaY || !matchesWheelShortcut(event, "adjustTerminalFontWheel")) return;
    event.preventDefault();
    event.stopPropagation();
    if (wheelFrame === null && wheelTimer === null) {
      pendingSize = props.fontSize ?? FONT_SIZE_DEFAULT;
    }
    pendingSize = clampFontSize(pendingSize - Math.sign(event.deltaY) * FONT_SIZE_STEP);
    if (wheelFrame !== null) return;
    // Each ConPTY resize can repaint an entire TUI at the previous dimensions.
    if (wheelTimer !== null || isWindows && isLocalShell && (terminal.buffer.active.type === "alternate"
      || terminalCore(terminal)?.coreService?.isCursorHidden)) {
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(commitWheel, 120);
    } else {
      wheelFrame = requestAnimationFrame(commitWheel);
    }
  }
  function cancelWheel() {
    if (wheelTimer !== null) window.clearTimeout(wheelTimer);
    wheelTimer = null;
    if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
    wheelFrame = null;
  }
  host.addEventListener("wheel", handleWheel, { capture: true, passive: false });
  let preeditRender: ReturnType<Terminal["onRender"]> | undefined;
  let preeditView: HTMLElement | null = null;
  let preeditScreen: HTMLElement | null = null;
  function startPreedit() {
    preeditScreen = host.querySelector(".xterm-screen");
    preeditView = host.querySelector(".composition-view");
    hideSuggestions();
    preeditRender ??= terminal.onRender(alignPreedit);
  }
  host.addEventListener("compositionstart", startPreedit, true);

  // xterm repeats its inline positioning on a timer. Keep both elements
  // anchored through that second pass without changing the buffer cursor.
  function alignPreedit() {
    const input = terminal.textarea;
    if (!input || !preeditScreen || !preeditView) return;
    const width = parseFloat(preeditScreen.style.width);
    const height = parseFloat(preeditScreen.style.height);
    const caret = findPreeditCaret(terminal);
    let left = parseFloat(input.style.left);
    if (caret && Number.isFinite(width) && Number.isFinite(height)) {
      left = caret.x * width / terminal.cols;
      host.dataset.imeCaret = "";
      host.style.setProperty("--terminal-ime-left", left + "px");
      host.style.setProperty("--terminal-ime-top", (caret.y * height / terminal.rows) + "px");
    } else {
      resetPreeditCaret();
    }
    const room = width - left;
    if (!Number.isFinite(room)) return;
    // Only a run spanning the entire grid can overflow. Keep its typed end
    // visible on narrow splits without forcing layout for short compositions.
    if (parseFloat(input.style.width) >= width) preeditView.scrollLeft = preeditView.scrollWidth;
    const value = `${Math.max(0, room)}px`;
    if (host.style.getPropertyValue("--terminal-ime-room") !== value) {
      host.style.setProperty("--terminal-ime-room", value);
    }
  }
  function resetPreeditCaret() {
    if (!host.hasAttribute("data-ime-caret")) return;
    delete host.dataset.imeCaret;
    host.style.removeProperty("--terminal-ime-left");
    host.style.removeProperty("--terminal-ime-top");
  }
  function clearPreedit() {
    resetPreeditCaret();
    preeditRender?.dispose();
    preeditRender = undefined;
    preeditScreen = null;
    preeditView = null;
    host.style.removeProperty("--terminal-ime-room");
  }
  host.addEventListener("compositionupdate", alignPreedit);
  host.addEventListener("compositionend", clearPreedit);

  function pasteFromClipboard() {
    void navigator.clipboard
      ?.readText()
      .then((text) => {
        if (text) {
          terminal.paste(text);
        }
      })
      .catch(() => {});
  }

  // The terminal's hidden textarea also listens for `paste`. Intercept the
  // native event in capture phase so Cmd/Ctrl+V and application-menu Paste
  // share one path and cannot send the clipboard contents twice.
  function handlePaste(event: ClipboardEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const text = event.clipboardData?.getData("text/plain");
    if (text) {
      terminal.paste(text);
    }
  }
  host.addEventListener("paste", handlePaste, true);

  // Configurable right-click behaviour (paste, copy-or-paste, native menu…).
  function handleContextMenu(event: MouseEvent) {
    const action = props.rightClick ?? RIGHT_CLICK_DEFAULT;
    if (action === "menu") {
      return;
    }
    event.preventDefault();
    if (action === "none") {
      return;
    }
    if (action === "paste") {
      pasteFromClipboard();
      return;
    }
    const selection = terminal.getSelection();
    if (selection) {
      void navigator.clipboard?.writeText(selection).catch(() => {});
      terminal.clearSelection();
    } else {
      pasteFromClipboard();
    }
  }
  host.addEventListener("contextmenu", handleContextMenu);

  let rendererTimer: number | null = null;
  function cancelRendererRelease() {
    if (rendererTimer === null) return;
    window.clearTimeout(rendererTimer);
    rendererTimer = null;
    parkedRenderers.delete(releaseRenderer);
  }

  function releaseRenderer() {
    cancelRendererRelease();
    const addon = webgl;
    if (!addon) return;
    webgl = null;
    gpuRenderers.delete(addon);
    addon.dispose();
  }

  function syncRenderer() {
    cancelRendererRelease();
    // WebGL hard-codes a one-pixel underline. Use xterm's DOM renderer for
    // the thick variant so its native blink/visibility/scroll semantics remain
    // intact; restore GPU for other shapes and full-screen applications.
    const thickUnderline = terminal.buffer.active.type === "normal"
      && getTerminalCursorPreferences().cursorStyle === "thick-underline";
    const wantsGpu = (props.gpuAcceleration ?? true) && container !== null && !thickUnderline
      && performance.now() >= gpuRetryAfter;
    if (wantsGpu === (webgl !== null)) {
      return;
    }
    if (!wantsGpu) {
      releaseRenderer();
      scheduleFit();
      return;
    }
    if (gpuRenderers.size >= RENDERER_BUDGET) {
      parkedRenderers.values().next().value?.();
    }
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (webgl === addon) {
          if (isWindows) gpuRetryAfter = performance.now() + 30_000;
          releaseRenderer();
          scheduleFit();
        }
      });
      terminal.loadAddon(addon);
      webgl = addon;
      gpuRenderers.add(addon);
      scheduleFit();
    } catch {
      // WebGL may be unavailable in the webview; the DOM renderer still works.
      if (isWindows) gpuRetryAfter = performance.now() + 30_000;
      webgl = null;
    }
  }

  function update(next: TerminalLiveProps) {
    const previous = props;
    props = next;
    if (previous.gpuAcceleration === false && next.gpuAcceleration !== false) gpuRetryAfter = 0;

    // A detached DOM renderer would measure glyphs at zero width. Reapply
    // pending settings once the host has a layout box again.
    if (opened && !container) return;
    applyMetrics(next);
    if (previous.gpuAcceleration !== next.gpuAcceleration) {
      syncRenderer();
    }
  }

  function applyMetrics(next: TerminalLiveProps) {
    if (next.fontSize != null) {
      const size = clampFontSize(next.fontSize);
      if (terminal.options.fontSize !== size) {
        terminal.options.fontSize = size;
        scheduleFit();
      }
    }
    if (next.fontFamily != null && terminal.options.fontFamily !== next.fontFamily) {
      terminal.options.fontFamily = next.fontFamily;
      scheduleFit();
    }
    if (next.lineHeight != null) {
      const value = clampTerminalLineHeight(next.lineHeight);
      if (terminal.options.lineHeight !== value) {
        terminal.options.lineHeight = value;
        scheduleFit();
      }
    }
    if (next.letterSpacing != null) {
      const value = clampTerminalLetterSpacing(next.letterSpacing);
      if (terminal.options.letterSpacing !== value) {
        terminal.options.letterSpacing = value;
        scheduleFit();
      }
    }
  }

  function attach(nextContainer: HTMLElement, focus: boolean) {
    container = nextContainer;
    nextContainer.appendChild(host);
    watchResolution();

    if (!opened) {
      opened = true;
      // Opening needs a laid-out element: xterm measures the cell size from the
      // DOM, and measuring a detached node yields zero.
      terminal.open(host);
      syncRenderer();
      // Parse ordinary output at the visible width, not xterm's default 80
      // columns. Serialized screens must retain their source geometry first.
      if (!restoredSnapshot && !isPaneDragging()) fit();

      // Repaint output that arrived before this terminal existed, then stream
      // subsequent chunks. Reading the backlog and subscribing happens
      // synchronously so no chunk is missed or written twice. Because the
      // instance now outlives the view, this runs once per window, not on every
      // tab switch.
      if (sessionId) {
        if (restoredSnapshot) {
          // The serializer records the terminal's state rather than its raw
          // history. Parse it at its source geometry first, then fit it to the
          // returning window. This avoids zsh prompt EOL markers (`%`) becoming
          // visible extra lines when the two windows have different widths.
          restoringSnapshot = true;
          void writeReplay(restoredSnapshot.data, () => {
            restoringSnapshot = false;
            scheduleFit();
          }).catch((error: unknown) => toast(error instanceof Error ? error.message : "恢复终端显示失败。", "error"));
        } else {
          const backlog = setup.getBacklog?.(sessionId) ?? "";
          if (backlog) {
            // A backlog is history, not a live conversation. Parsing it replays
            // any query it contains — cursor position, device attributes — and
            // xterm answers those by writing to the PTY, injecting a reply to a
            // question that was already answered when the bytes first arrived.
            // PSReadLine then waits mid-sequence and swallows the next key the
            // user presses, which is how the first character typed into a freshly
            // detached local terminal disappeared.
            void writeReplay(backlog).catch((error: unknown) => toast(error instanceof Error ? error.message : "恢复终端显示失败。", "error"));
          }
        }
        unsubscribeOutput = setup.subscribeOutput?.(sessionId, (data) =>
          new Promise<void>((resolve) => terminal.write(data, resolve)));
      } else {
        terminal.write(welcomeOutput.join("\r\n"));
      }
    } else {
      applyMetrics(props);
      syncRenderer();
      terminal.refresh(0, terminal.rows - 1);
    }

    host.dataset.cursorStyle = terminal.buffer.active.type === "normal"
      ? getTerminalCursorPreferences().cursorStyle : "";
    if (focus) {
      terminal.focus();
    }
    scheduleFit();
  }

  function applyCursor() {
    // Full-screen applications own their cursor until they leave the alternate
    // screen. Read the latest preference on return, including changes made in
    // another window while this terminal was hidden or running an application.
    if (terminal.buffer.active.type !== "normal") return;
    host.dataset.cursorStyle = getTerminalCursorPreferences().cursorStyle;
    const cursor = getTerminalCursorOptions();
    terminal.options.cursorStyle = cursor.cursorStyle;
    terminal.options.cursorBlink = cursor.cursorBlink;
    // Clear DEC overrides locally, without sending input to the remote shell.
    terminal.write("\x1b[0 q");
    syncRenderer();
  }

  function detach(previousContainer: HTMLElement) {
    if (container !== previousContainer) {
      return;
    }
    // xterm emits focus-out only if the CLI enabled DECSET 1004.
    resetBackspaceAcceleration();
    cancelWheel();
    resolution?.removeEventListener("change", onResolutionChange);
    terminal.blur();
    clearPreedit();
    container = null;
    hideSuggestions();
    host.remove();
    if (isWindows && webgl && gpuRenderers.size <= RENDERER_BUDGET) {
      parkedRenderers.add(releaseRenderer);
      rendererTimer = window.setTimeout(releaseRenderer, RENDERER_GRACE_MS);
    } else {
      releaseRenderer();
    }
  }

  function dispose() {
    instances.delete(key);
    resizeObserver.disconnect();
    resolution?.removeEventListener("change", onResolutionChange);
    unsubscribeDragEnd();
    if (resizeFrame !== null) {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = null;
    }
    if (cursorRestoreTimer !== null) {
      window.clearTimeout(cursorRestoreTimer);
      cursorRestoreTimer = null;
    }
    cancelWheel();
    host.removeEventListener("wheel", handleWheel, true);
    clearPreedit();
    host.removeEventListener("compositionstart", startPreedit, true);
    host.removeEventListener("compositionupdate", alignPreedit);
    host.removeEventListener("compositionend", clearPreedit);
    host.removeEventListener("paste", handlePaste, true);
    host.removeEventListener("contextmenu", handleContextMenu);
    hideSuggestions();
    suggestionMenu.removeEventListener("scroll", renderSuggestionItems);
    suggestionMenu.remove();
    window.removeEventListener("scroll", onWindowScroll, true);
    window.removeEventListener("resize", onWindowResize);
    window.removeEventListener("dssh:command-completion-settings", onCompletionSettingChange);
    window.removeEventListener("storage", onCompletionSettingChange);
    host.removeEventListener("focusout", resetBackspaceAcceleration);
    host.removeEventListener("compositionstart", resetBackspaceAcceleration);
    window.removeEventListener("blur", resetBackspaceAcceleration);
    window.removeEventListener("keyup", releaseBackspace);
    window.removeEventListener(commandHistoryClearedEvent, onHistoryCleared);
    unsubscribeOutput?.();
    searchHit.clear();
    bufferChangeDisposable.dispose();
    selectionDisposable.dispose();
    dataDisposable.dispose();
    scrollDisposable.dispose();
    releaseRenderer();
    terminal.dispose();
    resumeOutputButton.onclick = null;
    host.remove();
  }

  return {
    handle: {
      terminal,
      update,
      attach,
      detach,
      focus: () => terminal.focus(),
      serialize: () => {
        if (!opened) {
          return null;
        }
        try {
          return {
            data: serializeAddon.serialize({ scrollback: terminal.rows * 4 }),
            cols: terminal.cols,
            rows: terminal.rows,
          };
        } catch {
          return null;
        }
      },
    },
    dispose,
    transparent,
    applyCursor,
    setOutputPaused,
    replaceOutput: (data: string) => {
      // In-band reset is ordered behind earlier writes. A synchronous reset
      // would race xterm's pending parser and corrupt the replacement screen.
      return writeReplay("\x18\x1bc" + data, applyCursor);
    },
  };
}
