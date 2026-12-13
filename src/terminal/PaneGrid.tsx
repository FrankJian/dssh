import { Suspense, useEffect, useRef } from "react";
import type { TerminalSession, TerminalSize } from "../models";
import type { RightClickAction } from "../settings/settings";
import { LazyTerminalView } from "./LazyTerminalView";
import { beginPaneDrag, endPaneDrag } from "./paneDrag";
import { paneSessionIds, type PaneLayout, type PaneNode, type PaneSplit } from "./usePaneLayout";
import type { TerminalOutputListener } from "./useTerminalSessions";

const MIN_RATIO = 0.12;

interface PaneGridProps {
  attentionSessionIds?: ReadonlySet<string>;
  layout: PaneLayout;
  focusedPaneId: string | null;
  /** Temporarily render one leaf while preserving the underlying pane tree. */
  zoomedPaneId?: string | null;
  sessions: TerminalSession[];
  getBacklog: (sessionId: string) => string;
  subscribeOutput: (sessionId: string, listener: TerminalOutputListener) => () => void;
  onTerminalKey: (sessionId: string, event: KeyboardEvent) => boolean;
  onPaneData: (sessionId: string, data: string) => Promise<void> | void;
  onPaneResize: (sessionId: string, size: TerminalSize) => void;
  onFocusPane: (sessionId: string) => void;
  onRatios: (splitId: string, ratios: [number, number]) => void;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  letterSpacing: number;
  copyOnSelect: boolean;
  rightClick: RightClickAction;
  gpuAcceleration: boolean;
  backgroundAlpha?: number;
  hasWallpaper?: boolean;
  onFontSizeChange: (size: number) => void;
}

export function PaneGrid({
  attentionSessionIds,
  layout,
  focusedPaneId,
  zoomedPaneId,
  sessions,
  getBacklog,
  subscribeOutput,
  onTerminalKey,
  onPaneData,
  onPaneResize,
  onFocusPane,
  onRatios,
  fontSize,
  fontFamily,
  lineHeight,
  letterSpacing,
  copyOnSelect,
  rightClick,
  gpuAcceleration,
  backgroundAlpha,
  hasWallpaper,
  onFontSizeChange,
}: PaneGridProps) {
  const cleanupDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupDrag.current?.(), []);

  function startDrag(split: PaneSplit, event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    cleanupDrag.current?.();
    const grid = event.currentTarget.parentElement;
    if (!grid) {
      return;
    }
    const rect = grid.getBoundingClientRect();
    const total = split.dir === "h" ? rect.width : rect.height;
    if (total <= 0) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    const startPos = split.dir === "h" ? event.clientX : event.clientY;
    const startRatios = [...split.ratios] as [number, number];
    const minRatio = Math.min(MIN_RATIO, Math.min(...startRatios) / 2);

    // A mouse can report moves far more often than the screen refreshes.
    // Collapse them to one layout update per frame so a drag cannot queue up
    // more work than it can draw.
    let pendingPos: number | null = null;
    let frame: number | null = null;

    const applyPending = () => {
      frame = null;
      if (pendingPos === null) {
        return;
      }
      const deltaFraction = (pendingPos - startPos) / total;
      pendingPos = null;
      const first = startRatios[0] + deltaFraction;
      const second = startRatios[1] - deltaFraction;
      if (first < minRatio || second < minRatio) {
        return;
      }
      onRatios(split.id, [first, second]);
    };

    const handleMove = (moveEvent: MouseEvent) => {
      pendingPos = split.dir === "h" ? moveEvent.clientX : moveEvent.clientY;
      if (frame === null) {
        frame = requestAnimationFrame(applyPending);
      }
    };
    let finished = false;
    const handleUp = () => {
      if (finished) return;
      finished = true;
      cleanupDrag.current = null;
      window.removeEventListener("blur", handleUp);
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      applyPending();
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      // Releases the terminals to fit against their final size.
      endPaneDrag();
    };
    cleanupDrag.current = handleUp;
    window.addEventListener("blur", handleUp);
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    document.body.style.cursor = split.dir === "h" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    beginPaneDrag();
  }

  function renderNode(node: PaneNode): React.ReactNode {
    if (node.type === "leaf") {
      const session = sessions.find((item) => item.id === node.sessionId);
      return (
        // Keyed by session: without it React reconciles panes by position, so
        // closing or splitting one would hand an existing view a different
        // session and cross-wire the terminals that outlive the change.
        <div
          aria-label={`终端分屏 ${paneSessionIds(layout).indexOf(node.sessionId) + 1}${session ? `：${session.title}` : ""}`}
          className="pane"
          data-focused={node.sessionId === focusedPaneId}
          key={node.sessionId}
          onMouseDownCapture={() => onFocusPane(node.sessionId)}
          role="group"
        >
          {attentionSessionIds?.has(node.sessionId) ? <span className="agent-attention-pane" role="status">需要处理</span> : null}
          <div className="pane__body">
            <Suspense fallback={<div className="terminal-loading">正在加载终端...</div>}>
              <LazyTerminalView
                autoFocus={node.sessionId === focusedPaneId}
                backgroundAlpha={backgroundAlpha}
                copyOnSelect={copyOnSelect}
                fontFamily={fontFamily}
                fontSize={fontSize}
                letterSpacing={letterSpacing}
                lineHeight={lineHeight}
                getBacklog={getBacklog}
                gpuAcceleration={gpuAcceleration}
                hasWallpaper={hasWallpaper}
                isLocalShell={session?.kind === "local"}
                onKey={(event) => onTerminalKey(node.sessionId, event)}
                onData={(data) => onPaneData(node.sessionId, data)}
                onFontSizeChange={onFontSizeChange}
                onResize={(size) => onPaneResize(node.sessionId, size)}
                rightClick={rightClick}
                sessionId={node.sessionId}
                subscribeOutput={subscribeOutput}
              />
            </Suspense>
          </div>
        </div>
      );
    }

    return (
      <div className="pane-grid" data-dir={node.dir} key={node.id}>
        <div className="pane-grid__child" style={{ flexGrow: node.ratios[0], flexBasis: 0 }}>
          {renderNode(node.children[0])}
        </div>
        <div
          aria-label="调整终端分屏大小"
          aria-valuemin={Math.round(MIN_RATIO * 100)}
          aria-valuemax={Math.round((1 - MIN_RATIO) * 100)}
          aria-valuenow={Math.round(node.ratios[0] * 100)}
          aria-orientation={node.dir === "h" ? "vertical" : "horizontal"}
          className="pane-divider"
          data-dir={node.dir}
          tabIndex={0}
          onKeyDown={(event) => {
            const decrease = node.dir === "h" ? "ArrowLeft" : "ArrowUp";
            const increase = node.dir === "h" ? "ArrowRight" : "ArrowDown";
            if (![decrease, increase, "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const value = event.key === "Home" ? MIN_RATIO : event.key === "End" ? 1 - MIN_RATIO
              : node.ratios[0] + (event.key === decrease ? -1 : 1) * (event.shiftKey ? 0.1 : 0.02);
            const first = Math.max(MIN_RATIO, Math.min(1 - MIN_RATIO, value));
            onRatios(node.id, [first, 1 - first]);
          }}
          onMouseDown={(event) => startDrag(node, event)}
          role="separator"
        />
        <div className="pane-grid__child" style={{ flexGrow: node.ratios[1], flexBasis: 0 }}>
          {renderNode(node.children[1])}
        </div>
      </div>
    );
  }

  function findLeaf(node: PaneNode, sessionId: string): PaneNode | null {
    if (node.type === "leaf") {
      return node.sessionId === sessionId ? node : null;
    }
    return findLeaf(node.children[0], sessionId) ?? findLeaf(node.children[1], sessionId);
  }

  const zoomedLeaf = zoomedPaneId ? findLeaf(layout.root, zoomedPaneId) : null;

  return (
    <section className="pane-workspace" aria-label={zoomedLeaf ? "聚焦终端分屏" : "终端分屏"}>
      {renderNode(zoomedLeaf ?? layout.root)}
    </section>
  );
}
