import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useSidebarResize } from "./useSidebarResize";
import { MIN_COMPACT_MAIN_WIDTH, boundedSize, fitWorkspaceDocks, workspaceDockGrid, type AssistantDockPosition } from "./assistantDock";
import { beginPaneDrag, endPaneDrag } from "../terminal/paneDrag";

const DOCK_TRANSITION_MS = 220;

interface AppLayoutProps {
  titleBar: ReactNode;
  activityBar: ReactNode | null;
  sidebar: ReactNode | null;
  sidebarVisible?: boolean;
  onSidebarCollapse?: () => void;
  main: ReactNode;
  viewKey?: string;
  /** Shared auxiliary dock: AI can move; host tools stay on the right. */
  rightPanel?: ReactNode | null;
  panelPosition?: AssistantDockPosition;
  sidebarWidth: number;
  onSidebarWidthChange: (width: number) => void;
  rightPanelWidth: number;
  panelWidthLimit?: number;
  panelExpanded?: boolean;
  onRightPanelWidthChange: (width: number, expanded?: boolean) => void;
  panelHeight?: number;
  onPanelHeightChange?: (height: number) => void;
}

export function AppLayout({ titleBar, activityBar, sidebar, main, viewKey, rightPanel, sidebarVisible = true, onSidebarCollapse,
  panelPosition = "right", sidebarWidth, onSidebarWidthChange, rightPanelWidth, panelWidthLimit, panelExpanded,
  onRightPanelWidthChange, panelHeight = 320, onPanelHeightChange,
}: AppLayoutProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const cleanupDrag = useRef<(() => void) | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const [dockTransition, setDockTransition] = useState(false);
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main || viewKey === undefined) return;
    const animation = main.animate([{ opacity: .72 }, { opacity: 1 }], {
      duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)",
    });
    return () => animation.cancel();
  }, [viewKey]);
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight - 32, rail: 48 }));
  const panelOpen = Boolean(rightPanel);
  const bottom = panelPosition === "bottom";

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      setSize({ width: body.clientWidth, height: body.clientHeight, rail: railRef.current?.offsetWidth ?? 0 });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (railRef.current) observer.observe(railRef.current);
    return () => observer.disconnect();
  }, [Boolean(activityBar)]);
  useEffect(() => () => { cleanupDrag.current?.(); }, [panelPosition, panelOpen]);

  const fitted = fitWorkspaceDocks({ width: size.width, height: size.height, railWidth: activityBar ? size.rail : 0,
    sidebarWidth, panelWidth: rightPanelWidth, panelWidthLimit, expanded: panelExpanded, panelHeight, sidebar: Boolean(sidebar) && sidebarVisible, panel: panelOpen, position: panelPosition });
  const sidebarOpen = fitted.showSidebar;
  const sidebarResize = useSidebarResize({
    active: sidebarOpen, viewKey, width: fitted.sidebarWidth, min: Math.min(220, fitted.sidebarMax),
    max: fitted.sidebarMax, onCommit: onSidebarWidthChange, onCollapse: onSidebarCollapse,
  });
  const sidebarShown = sidebarOpen && !sidebarResize.snapping;
  const lastOpenSidebarWidth = useRef(fitted.sidebarWidth);
  useLayoutEffect(() => {
    if (sidebarOpen) lastOpenSidebarWidth.current = fitted.sidebarWidth;
  }, [sidebarOpen, fitted.sidebarWidth]);
  const sidebarTrackWidth = sidebarShown ? sidebarResize.width : lastOpenSidebarWidth.current;
  const panelSize = bottom ? fitted.panelHeight : fitted.panelWidth;
  const lastOpenPanel = useRef({ position: panelPosition, size: panelSize });
  useLayoutEffect(() => {
    if (panelOpen) lastOpenPanel.current = { position: panelPosition, size: panelSize };
  }, [panelOpen, panelPosition, panelSize]);
  const panelTrack = panelOpen ? { position: panelPosition, size: panelSize } : lastOpenPanel.current;
  const lastPanelContent = useRef(rightPanel);
  useLayoutEffect(() => { if (rightPanel) lastPanelContent.current = rightPanel; }, [rightPanel]);
  const previousDocks = useRef({ sidebarOpen, panelOpen, panelPosition });
  const hasActivityBar = Boolean(activityBar);
  useLayoutEffect(() => {
    const previous = previousDocks.current;
    const changed = previous.sidebarOpen !== sidebarOpen || previous.panelOpen !== panelOpen
      || (panelOpen && previous.panelPosition !== panelPosition);
    previousDocks.current = { sidebarOpen, panelOpen, panelPosition };
    if (!changed || !hasActivityBar) return;
    setDockTransition(true);
    // Fit the terminal once the docks stop moving so intermediate sizes
    // do not reflow the terminal buffer or resize the remote PTY.
    beginPaneDrag();
    let pending = true;
    const finish = () => {
      if (!pending) return;
      pending = false;
      endPaneDrag();
      setDockTransition(false);
    };
    const timer = window.setTimeout(finish, DOCK_TRANSITION_MS + 34);
    return () => {
      window.clearTimeout(timer);
      finish();
    };
  }, [hasActivityBar, sidebarOpen, panelOpen, panelPosition]);

  // Animate the same DOM nodes when the grid changes orientation. Width and
  // height reveal the new layout without scaling text or remounting the editor.
  const dockGeometry = useRef<{ position: AssistantDockPosition; open: boolean; rects: DOMRect[] } | null>(null);
  const dockAnimations = useRef<Animation[]>([]);
  const dockMotionFrame = useRef<number | null>(null);
  useLayoutEffect(() => {
    const nodes = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(":scope > .main-column, :scope > .right-dock") ?? []);
    const previous = dockGeometry.current;
    const moved = previous?.open && panelOpen && previous.position !== panelPosition;
    if (moved || (previous?.open && !panelOpen)) {
      dockAnimations.current.forEach((animation) => animation.cancel());
      if (dockMotionFrame.current !== null) cancelAnimationFrame(dockMotionFrame.current);
    }
    const rects = nodes.map((node) => node.getBoundingClientRect());
    if (moved) {
      dockAnimations.current = nodes.flatMap((node, index) => {
        const from = previous.rects[index] ?? rects[index];
        const to = rects[index];
        // The first animation keyframe immediately restores the old outer size.
        // Measure the content in the destination grid before applying it.
        const content = node.querySelector<HTMLElement>(":scope > .workspace-dock__content");
        const target = content?.getBoundingClientRect();
        const animations = [node.animate([
          { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)`, width: `${from.width}px`, height: `${from.height}px` },
          { transform: "translate(0, 0)", width: `${to.width}px`, height: `${to.height}px` },
        ], { duration: DOCK_TRANSITION_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" })];
        if (content && target) {
          const dimensions = { width: `${target.width}px`, height: `${target.height}px` };
          animations.push(content.animate([dimensions, dimensions], { duration: DOCK_TRANSITION_MS }));
        }
        return animations;
      });
    }
    dockGeometry.current = { position: panelPosition, open: panelOpen, rects };
    if (moved) {
      const track = () => {
        if (dockGeometry.current) dockGeometry.current.rects = nodes.map((node) => node.getBoundingClientRect());
        dockMotionFrame.current = dockAnimations.current.some((animation) => animation.playState === "running")
          ? requestAnimationFrame(track) : null;
      };
      dockMotionFrame.current = requestAnimationFrame(track);
    }
  });
  useLayoutEffect(() => {
    const nodes = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(":scope > .main-column, :scope > .right-dock") ?? []);
    const observer = new ResizeObserver(() => {
      if (dockGeometry.current) dockGeometry.current.rects = nodes.map((node) => node.getBoundingClientRect());
    });
    nodes.forEach((node) => observer.observe(node));
    return () => {
      observer.disconnect();
      dockAnimations.current.forEach((animation) => animation.cancel());
      if (dockMotionFrame.current !== null) cancelAnimationFrame(dockMotionFrame.current);
    };
  }, [hasActivityBar]);
  const resize = (axis: "x" | "y", current: number, set: (value: number) => void, sign: 1 | -1, min: number, max: number) => ({
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0) return;
      event.preventDefault();
      cleanupDrag.current?.();
      event.currentTarget.focus();
      const start = axis === "x" ? event.clientX : event.clientY;
      const oldCursor = document.body.style.cursor;
      const oldSelect = document.body.style.userSelect;
      const move = (next: globalThis.PointerEvent) => {
        const delta = ((axis === "x" ? next.clientX : next.clientY) - start) * sign;
        const widthDelta = fullWidth && delta < -3 ? Math.min(delta, -MIN_COMPACT_MAIN_WIDTH) : delta;
        set(boundedSize(current + widthDelta, min, max));
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("blur", stop);
        window.removeEventListener("keydown", escape);
        document.body.style.cursor = oldCursor;
        document.body.style.userSelect = oldSelect;
        cleanupDrag.current = null;
      };
      const escape = (key: globalThis.KeyboardEvent) => { if (key.key === "Escape") stop(); };
      cleanupDrag.current = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("blur", stop);
      window.addEventListener("keydown", escape);
      document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const decrease = axis === "x" ? "ArrowLeft" : "ArrowUp";
      const increase = axis === "x" ? "ArrowRight" : "ArrowDown";
      if (![decrease, increase, "Home", "End"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const direction = (event.key === increase ? 1 : -1) * sign;
      // Step out of the full-width snap zone in one keystroke.
      const step = fullWidth && direction < 0 ? MIN_COMPACT_MAIN_WIDTH : event.shiftKey ? 40 : 16;
      set(event.key === "Home" ? min : event.key === "End" ? max
        : boundedSize(current + direction * step, min, max));
    },
  });

  const grid = workspaceDockGrid({ rail: Boolean(activityBar), sidebar: Boolean(sidebar) && sidebarVisible, panel: panelOpen,
    position: panelTrack.position, sizes: fitted, animateSidebar: hasActivityBar, animatePanel: hasActivityBar });
  const panelMin = bottom ? Math.min(220, fitted.panelHeightMax) : Math.min(280, fitted.panelMax);
  const fullWidth = panelOpen && !bottom && panelExpanded && panelSize === fitted.panelMax;
  const panelMax = bottom ? fitted.panelHeightMax : fitted.panelMax;
  const setPanelSize = bottom ? onPanelHeightChange ?? (() => {}) : (width: number) => onRightPanelWidthChange(width, width > fitted.normalMax);

  return <div className="app-shell" data-dock-transition={dockTransition} style={{
    "--workspace-rail-width": `${activityBar ? size.rail : 0}px`,
    "--workspace-sidebar-width": `${sidebarTrackWidth}px`,
    "--workspace-dock-duration": `${DOCK_TRANSITION_MS}ms`,
    "--workspace-sidebar-progress": sidebarShown ? 1 : 0,
    transitionProperty: sidebarResize.dragging ? "--workspace-panel-progress" : undefined,
    "--workspace-panel-size": `${panelTrack.size}px`,
    "--workspace-panel-progress": panelOpen ? 1 : 0,
  } as CSSProperties}>
    {titleBar}
    <div className={`app-body app-body--dock-${panelTrack.position}`} ref={bodyRef} style={{
      display: "grid", ...grid,
    }}>
      {activityBar ? <div className="activity-rail" ref={railRef} style={{ gridArea: "rail" }}>{activityBar}</div> : null}
      {activityBar || sidebarOpen ? (
        <aside className="side-dock" data-sidebar-visible={sidebarShown} aria-hidden={!sidebarShown} inert={!sidebarShown} style={{ gridArea: "sidebar" }}>
          {sidebar ? <div className="side-dock__content">{sidebar}</div> : null}
        </aside>
      ) : null}
      {sidebar ? <div className="pane-resizer" style={{ gridArea: "sidebar-resizer", display: fitted.showSidebar ? undefined : "none" }}
        {...sidebarResize.separator} aria-label="调整侧栏宽度"
        title="拖动调整宽度，向左拖至边缘收起；双击恢复默认宽度" onDoubleClick={() => onSidebarWidthChange(288)} /> : null}
      <div className="main-column" inert={fullWidth} style={{ gridArea: "main", overflow: panelExpanded && !bottom ? "clip" : undefined }}>
        <div className="main-column__content" ref={mainRef}>{main}</div>
      </div>
      {panelOpen ? <div className={`pane-resizer${bottom ? " pane-resizer--horizontal" : ""}`} style={{ gridArea: "dock-resizer" }}
        {...resize(bottom ? "y" : "x", panelSize, setPanelSize, panelPosition === "left" ? 1 : -1, panelMin, panelMax)}
        role="separator" tabIndex={0} aria-orientation={bottom ? "horizontal" : "vertical"} aria-label={bottom ? "调整面板高度" : "调整面板宽度"}
        aria-valuemin={panelMin} aria-valuemax={panelMax} aria-valuenow={panelSize}
        title="拖动调整面板大小；方向键微调，双击恢复默认" onDoubleClick={() => setPanelSize(bottom ? 320 : 360)} /> : null}
      {hasActivityBar || panelOpen ? (
        <aside className={`right-dock workspace-dock workspace-dock--${panelTrack.position} is-glass-chrome`} inert={!panelOpen} style={{ gridArea: "dock" }}>
          <div className="workspace-dock__content" style={{
            width: panelTrack.position === "bottom" ? "100%" : panelTrack.size,
            height: panelTrack.position === "bottom" ? panelTrack.size : "100%",
          }}>{rightPanel ?? (dockTransition ? lastPanelContent.current : null)}</div>
        </aside>
      ) : null}
    </div>
  </div>;
}
