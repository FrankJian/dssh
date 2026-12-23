import type { IBufferLine, IMarker, Terminal } from "@xterm/xterm";
import { getActiveTerminalColors, subscribeTerminalThemeStore } from "../settings/terminalThemeStore";
import { applyTerminalBackgroundOverride } from "./themes/resolve";

function statusLine(term: Terminal) {
  return term.buffer.active.getLine(term.rows - 1)?.translateToString(true) ?? "";
}

function visiblePattern(line: string): string | undefined {
  if (!line.startsWith("/") && !line.startsWith("?")) return undefined;
  // Vim can append a right-aligned search count, e.g. "        [2/7]".
  return line.slice(1).replace(/\s+\[\s*\d+\/\s*>?\d+\]$/, "");
}

function matchColumns(line: IBufferLine, start: number, pattern: string): number {
  const first = line.getCell(start);
  if (!first?.getChars()) return 0;
  // Never evaluate a remote pattern. For Vim operators, offsets and wrapped
  // matches only the landing cell is known.
  const fallback = first.getWidth();
  if (/[\\^$*~\[]/.test(pattern)) return fallback;
  let offset = 0;
  let column = start;
  while (offset < pattern.length && column < line.length) {
    const cell = line.getCell(column);
    if (!cell?.getWidth()) return fallback;
    const chars = cell.getChars() || " ";
    if (!pattern.startsWith(chars, offset)) return fallback;
    offset += chars.length;
    column += cell.getWidth();
  }
  return offset === pattern.length ? column - start : fallback;
}

// Only change independently highlighted runs. A status bar or a selected
// line can contain the same word on a larger, continuous background.
function highlightBackground(line: IBufferLine, x: number) {
  if (x < 0 || x >= line.length) return;
  const cell = line.getCell(x);
  if (!cell) return;
  if (cell.isInverse()) return `inverse:${cell.getFgColorMode()}:${cell.getFgColor()}`;
  if (!cell.isBgDefault()) return `${cell.getBgColorMode()}:${cell.getBgColor()}`;
}

function highlightedColumns(line: IBufferLine, pattern: string, width: number) {
  const columns: number[] = [];
  if (!line.translateToString(true).includes(pattern)) return columns;
  for (let x = 0; x + width <= line.length; x++) {
    const bg = highlightBackground(line, x);
    if (!bg || bg === highlightBackground(line, x - 1) || bg === highlightBackground(line, x + width)) continue;
    if (line.translateToString(false, x, x + width) !== pattern) continue;
    let end = x + 1;
    while (end < x + width && highlightBackground(line, end) === bg) end++;
    if (end === x + width) columns.push(x);
  }
  return columns;
}

/** Local paint only. Never select text, send keys or collect the user's keystrokes. */
export function createTerminalSearchHit(term: Terminal) {
  const mark = document.createElement("div");
  mark.className = "terminal-search-hit";
  mark.setAttribute("aria-hidden", "true");
  let pending = false;
  let pattern = "";
  let watch: ReturnType<Terminal["onWriteParsed"]> | undefined;
  let landing: { x: number; y: number; width: number; cols: number; rows: number } | undefined;
  let searched = false;
  const rows = new Map<number, { marker: IMarker; key: string }>();
  let stopTheme: (() => void) | undefined;
  let render: ReturnType<Terminal["onRender"]> | undefined;

  function clearRows() {
    for (const row of rows.values()) row.marker.dispose();
    rows.clear();
  }

  function shadeOthers({ start, end }: { start: number; end: number }) {
    if (!landing || term.buffer.active.type !== "alternate") return;
    const { x, y, width } = landing;
    const colors = getActiveTerminalColors();
    const tint = applyTerminalBackgroundOverride(colors, {
      enabled: true, color: colors.yellow, opacity: 16,
    }).background;
    for (let row = start; row <= Math.min(end, term.rows - 2); row++) {
      const line = term.buffer.active.getLine(row);
      const columns = line ? highlightedColumns(line, pattern, width)
        .filter(column => row !== y || column !== x) : [];
      const previous = rows.get(row);
      const key = width + ":" + columns.join(",");
      // Decoration changes themselves request a render. Only update changed rows.
      if (previous?.key === key && previous.marker.line === row) continue;
      if (previous) {
        previous.marker.dispose();
        rows.delete(row);
      }
      if (!columns.length) continue;
      const marker = term.registerMarker(row - term.buffer.active.cursorY);
      if (!marker) continue;
      rows.set(row, { marker, key });
      for (const column of columns) {
        term.registerDecoration({
          marker, x: column, width, layer: "bottom",
          backgroundColor: tint, foregroundColor: colors.foreground,
        });
      }
    }
  }

  function stopShading() {
    render?.dispose();
    render = undefined;
    stopTheme?.();
    stopTheme = undefined;
    clearRows();
  }

  function resetMark() {
    stopShading();
    watch?.dispose();
    watch = undefined;
    pending = false;
    pattern = "";
    landing = undefined;
    mark.remove();
  }

  function clear() {
    searched = false;
    resetMark();
  }

  function paint() {
    const buffer = term.buffer.active;
    const { cursorX: x, cursorY: y } = buffer;
    if (buffer.type !== "alternate") return clear();
    if (landing && (x !== landing.x || y !== landing.y)) return resetMark();
    const status = statusLine(term);
    if (/^E\d+:/.test(status)) return resetMark();
    const echoed = visiblePattern(status);
    if (y === term.rows - 1) {
      // A slow connection may echo the prompt separately from the jump.
      if (echoed) pattern = echoed;
      return;
    }
    if (echoed) pattern = echoed;
    const line = buffer.getLine(y);
    if (!line || !pattern) return resetMark();
    const width = matchColumns(line, x, pattern);
    if (landing && landing.width !== width) return resetMark();
    if (landing && landing.cols === term.cols && landing.rows === term.rows) return;
    const screen = term.element?.querySelector(".xterm-screen");
    if (!width || !screen) return clear();
    searched = true;
    landing = { x, y, width, cols: term.cols, rows: term.rows };
    mark.classList.toggle("has-background", !!highlightBackground(line, x));
    mark.style.left = `${100 * x / term.cols}%`;
    mark.style.top = `${100 * y / term.rows}%`;
    mark.style.width = `${100 * width / term.cols}%`;
    mark.style.height = `${100 / term.rows}%`;
    if (mark.parentElement !== screen) screen.appendChild(mark);
    // Do not infer other hits for regexes, partial echoes or wrapped matches.
    if (line.translateToString(false, x, x + width) === pattern) {
      render ??= term.onRender(shadeOthers);
      stopTheme ??= subscribeTerminalThemeStore(() => {
        clearRows();
        shadeOthers({ start: 0, end: term.rows - 1 });
      });
      shadeOthers({ start: 0, end: term.rows - 1 });
    } else {
      stopShading();
    }
  }

  function input(data: string) {
    if (term.buffer.active.type !== "alternate") return;
    if (data === "/" || data === "?") {
      clear();
      pending = true;
      return;
    }
    if (pending && data !== "\r" && data !== "\n") {
      if (data === "\x1b" || data === "\x03") clear();
      return;
    }
    const repeat = data === "n" || data === "N";
    if (!pending && !(repeat && searched)) {
      if (watch) resetMark();
      return;
    }
    if (repeat && landing) {
      // Keep the old result visible during SSH latency. The next parsed jump
      // updates only the two rows whose active match changed.
      landing = undefined;
      return;
    }
    const prompt = visiblePattern(statusLine(term)) || (repeat ? pattern : "");
    resetMark();
    pattern = prompt;
    watch = term.onWriteParsed(paint);
  }

  return { input, clear };
}
