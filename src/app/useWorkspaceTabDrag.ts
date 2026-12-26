import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { overlapsTabMajority, type TabDropSide } from "./workspaceTabOrder";

interface DropTarget { id: string; side: TabDropSide; left: number; top: number; height: number; spaceWidth: number; spaceMargin?: number }
interface TabDrag {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  grabOffsetX: number;
  active: boolean;
  element: HTMLElement;
  direction: number;
  previousX: number;
  destination: DropTarget | null;
}

/** Internal sorting uses pointer capture, independent of Tauri's native file drops. */
export function useWorkspaceTabDrag(
  stripRef: RefObject<HTMLDivElement | null>,
  ids: string[],
  onReorder?: (source: string, target: string, side: TabDropSide) => void,
  tabWidth?: number,
) {
  const latest = useRef({ ids, onReorder });
  latest.current = { ids, onReorder };
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const dragRef = useRef<TabDrag | null>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null);
  const suppressClickRef = useRef(false);

  const stopScroll = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const clear = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.active) drag.element.dataset.dragReleaseLeft = String(drag.element.offsetLeft + (parseFloat(drag.element.style.translate) || 0));
    for (const property of ["translate", "position", "left", "top", "width", "height", "margin-left"]) drag?.element.style.removeProperty(property);
    if (drag?.element.hasPointerCapture(drag.pointerId)) drag.element.releasePointerCapture(drag.pointerId);
    point.current = null;
    setDraggedId(null);
    setTarget(null);
    stopScroll();
  }, [stopScroll]);

  useLayoutEffect(() => { clear(); }, [tabWidth, clear]);

  const locateTarget = useCallback((x: number, y: number): DropTarget | null => {
    const strip = stripRef.current;
    if (!strip) return null;
    const viewport = strip.getBoundingClientRect();
    if (x < viewport.left || x > viewport.right || y < viewport.top || y > viewport.bottom) {
      return null;
    }
    const drag = dragRef.current;
    if (!drag?.active) return null;
    const elements = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')].filter(item => item.dataset.tabId !== drag.id);
    const floating = drag.element.getBoundingClientRect();
    // Only a majority overlap can displace another tab. Use final layout
    // coordinates so the FLIP animation cannot make the preview oscillate.
    const leftOf = (item: HTMLElement) => viewport.left + strip.clientLeft + item.offsetLeft - strip.scrollLeft;
    let crossed = elements.find(item => {
      const left = leftOf(item);
      return overlapsTabMajority(floating.left, floating.width, left, item.offsetWidth);
    });
    let edgeIndex: number | null = null;
    if (!crossed && elements.length) {
      if (floating.left >= leftOf(elements[elements.length - 1]) + elements[elements.length - 1].offsetWidth) { crossed = elements[elements.length - 1]; edgeIndex = elements.length; drag.direction = 1; }
      else if (floating.right <= leftOf(elements[0])) { crossed = elements[0]; edgeIndex = 0; drag.direction = -1; }
    }
    if (crossed) {
      const index = edgeIndex ?? (elements.indexOf(crossed) + (drag.destination && drag.direction > 0 ? 1 : 0));
      const anchor = elements[index] ?? elements[elements.length - 1];
      const side = index < elements.length ? "before" : "after";
      if (anchor) {
        const next: DropTarget = { id: anchor.dataset.tabId!, side,
          left: anchor.offsetLeft, top: anchor.offsetTop, height: anchor.offsetHeight,
          spaceWidth: drag.element.offsetWidth };
        drag.destination = next;
        setTarget(current => current?.id === next.id && current?.side === next.side ? current : next);
      }
    }
    return drag.destination;
  }, [stripRef]);

  const moveFloatingTab = useCallback(() => {
    const drag = dragRef.current;
    const strip = stripRef.current;
    const position = point.current;
    if (!drag?.active || !strip || !position) return;
    const viewport = strip.getBoundingClientRect();
    const layoutLeft = viewport.left + strip.clientLeft + drag.element.offsetLeft - strip.scrollLeft;
    // Keep the label inside the scrolling viewport, so translating it cannot
    // inflate scrollWidth and keep edge scrolling alive indefinitely.
    const left = Math.max(viewport.left + 2, Math.min(position.x - drag.grabOffsetX, viewport.right - drag.element.offsetWidth - 2));
    drag.element.style.translate = `${left - layoutLeft}px`;
  }, [stripRef]);

  useEffect(() => {
    if (dragRef.current && (!ids.includes(dragRef.current.id) || !onReorder)) clear();
  }, [ids, onReorder, clear]);

  useEffect(() => {
    function updateScroll() {
      const strip = stripRef.current;
      const position = point.current;
      if (!strip || !position || !dragRef.current?.active) { stopScroll(); return; }
      const bounds = strip.getBoundingClientRect();
      const within = position.x >= bounds.left && position.x <= bounds.right && position.y >= bounds.top && position.y <= bounds.bottom;
      const edge = 28;
      const velocity = !within ? 0 : position.x < bounds.left + edge ? -Math.min(1, (bounds.left + edge - position.x) / edge)
        : position.x > bounds.right - edge ? Math.min(1, (position.x - bounds.right + edge) / edge) : 0;
      if (!velocity) { stopScroll(); return; }
      if (frame.current !== null) return;
      let lastTime: number | null = null;
      const tick = (time: number) => {
        if (!dragRef.current?.active || !point.current) { stopScroll(); return; }
        const elapsed = Math.min(32, lastTime === null ? 16 : time - lastTime);
        lastTime = time;
        strip!.scrollLeft += velocity * elapsed * 0.5;
        moveFloatingTab();
        locateTarget(point.current.x, point.current.y);
        frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
    }
    function activate(drag: TabDrag, event: PointerEvent) {
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return false;
        drag.active = true;
        suppressClickRef.current = true;
        for (const animation of drag.element.getAnimations()) animation.cancel();
        const bounds = { left: drag.element.offsetLeft, top: drag.element.offsetTop, width: drag.element.offsetWidth, height: drag.element.offsetHeight };
        const initial: DropTarget = { id: drag.id, side: "before", left: bounds.left, top: bounds.top,
          height: bounds.height, spaceWidth: bounds.width, spaceMargin: parseFloat(getComputedStyle(drag.element).marginLeft) || 0 };
        drag.destination = initial;
        setTarget(initial);
        Object.assign(drag.element.style, { position: "absolute", left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, marginLeft: "0px" });
        setDraggedId(drag.id);
      }
      return true;
    }
    function updatePosition(drag: TabDrag, event: PointerEvent) {
      point.current = { x: event.clientX, y: event.clientY };
      moveFloatingTab();
      if (event.clientX !== drag.previousX) drag.direction = Math.sign(event.clientX - drag.previousX);
      drag.previousX = event.clientX;
    }
    function move(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (!latest.current.onReorder || (!(event.buttons & 1) && drag.active)) { clear(); return; }
      if (!(event.buttons & 1)) return;
      const starting = !drag.active;
      if (!activate(drag, event)) return;
      if (starting) drag.element.setPointerCapture(drag.pointerId);
      event.preventDefault();
      updatePosition(drag, event);
      if (!starting) locateTarget(event.clientX, event.clientY);
      // Restart with the current direction and speed when the pointer moves.
      stopScroll();
      updateScroll();
    }
    function up(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const viewport = stripRef.current?.getBoundingClientRect();
      const within = viewport && event.clientX >= viewport.left && event.clientX <= viewport.right && event.clientY >= viewport.top && event.clientY <= viewport.bottom;
      let destination: DropTarget | null = null;
      if (within && latest.current.onReorder && activate(drag, event)) {
        updatePosition(drag, event);
        destination = locateTarget(event.clientX, event.clientY);
      }
      if (drag.active) event.preventDefault();
      clear();
      if (destination && destination.id !== drag.id && latest.current.ids.includes(drag.id) && latest.current.ids.includes(destination.id)) {
        latest.current.onReorder?.(drag.id, destination.id, destination.side);
      }
    }
    function cancel(event: PointerEvent) {
      if (event.pointerId === dragRef.current?.pointerId) clear();
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape" && dragRef.current) {
        event.preventDefault(); event.stopPropagation(); clear();
      }
    }
    function resetClick() { suppressClickRef.current = false; }
    document.addEventListener("pointerdown", resetClick, true);
    document.addEventListener("pointermove", move, { capture: true, passive: false });
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("lostpointercapture", cancel, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", clear);
    return () => {
      clear();
      document.removeEventListener("pointerdown", resetClick, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.removeEventListener("lostpointercapture", cancel, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", clear);
    };
  }, [clear, locateTarget, moveFloatingTab, stopScroll, stripRef]);

  function pointerDown(event: ReactPointerEvent<HTMLElement>, id: string) {
    if (event.button !== 0 || !event.isPrimary || !onReorder ||
      (event.target instanceof Element && event.target.closest("input, .tab__close"))) return;
    clear();
    dragRef.current = { id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, grabOffsetX: event.clientX - event.currentTarget.getBoundingClientRect().left, active: false, direction: 1, previousX: event.clientX, destination: null, element: event.currentTarget };
  }
  return { draggedId, target, pointerDown, suppressClick: () => suppressClickRef.current };
}
