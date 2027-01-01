import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { beginPaneDrag, endPaneDrag } from "../terminal/paneDrag";
import { boundedSize } from "./assistantDock";

const SNAP_WIDTH = 128;

interface SidebarResizeOptions {
  width: number;
  min: number;
  max: number;
  active: boolean;
  viewKey?: string;
  onCommit: (width: number) => void;
  onCollapse?: () => void;
}

/** Keep preview sizes out of persisted preferences, including during snap-back. */
export function useSidebarResize({ width, min, max, active, viewKey, onCommit, onCollapse }: SidebarResizeOptions) {
  const [preview, setPreview] = useState<number | null>(null);
  const drag = useRef<{ pointer: number; origin: number; stop: () => void } | null>(null);
  useLayoutEffect(() => () => drag.current?.stop(), [active, viewKey, min, max, width]);

  function collapse() {
    onCollapse?.();
    document.querySelector<HTMLButtonElement>("[data-sidebar-details-toggle]")?.focus({ preventScroll: true });
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!active || event.button !== 0 || drag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    handle.focus();
    handle.setPointerCapture(pointer);
    const oldCursor = document.body.style.cursor;
    const oldSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    beginPaneDrag();
    const stop = () => {
      if (!drag.current) return;
      drag.current = null;
      window.removeEventListener("blur", stop);
      window.removeEventListener("keydown", escape, true);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      document.body.style.cursor = oldCursor;
      document.body.style.userSelect = oldSelect;
      setPreview(null);
      endPaneDrag();
    };
    const escape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    };
    drag.current = { pointer, origin: event.clientX, stop };
    window.addEventListener("blur", stop);
    window.addEventListener("keydown", escape, true);
  }

  function resize(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const raw = width + event.clientX - current.origin;
    const snap = onCollapse && raw <= SNAP_WIDTH;
    if (!commit) {
      setPreview(snap ? 0 : boundedSize(raw, onCollapse ? SNAP_WIDTH : min, max));
      return;
    }
    current.stop();
    if (snap) collapse();
    else if (raw !== width) onCommit(boundedSize(raw, min, max));
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current.stop();
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (drag.current || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 40 : 16;
    const next = event.key === "Home" ? min : event.key === "End" ? max
      : event.key === "ArrowLeft" ? width - step : event.key === "ArrowRight" ? width + step : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "ArrowLeft" && width === min && onCollapse) collapse();
    else onCommit(boundedSize(next, min, max));
  }

  const value = preview ?? width;
  return {
    width: value, snapping: value === 0, dragging: preview !== null,
    separator: {
      role: "separator", tabIndex: active ? 0 : -1, "aria-orientation": "vertical" as const,
      "aria-valuemin": onCollapse ? 0 : min, "aria-valuemax": max, "aria-valuenow": value,
      "aria-valuetext": value === 0 ? "释放以收起侧栏" : undefined,
      onPointerDown: start,
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => resize(event, false),
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => resize(event, true),
      onPointerCancel: cancel, onLostPointerCapture: cancel, onKeyDown: keyboard,
    },
  };
}
