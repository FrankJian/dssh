import { useLayoutEffect, useRef, type RefObject } from "react";

/** Animate chrome only; workspace children keep their existing DOM ownership. */
export function useWorkspaceTabMotion(stripRef: RefObject<HTMLDivElement | null>, layoutKey: string, dragging = false) {
  const wasDragging = useRef(false);
  const previous = useRef<Map<string, number> | null>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const positions = new Map<string, number>();
    const duration = parseFloat(getComputedStyle(strip).getPropertyValue("--workspace-tab-motion")) || 150;
    for (const element of strip.querySelectorAll<HTMLElement>("[data-tab-id]")) {
      const id = element.dataset.tabId!;
      const left = element.offsetLeft;
      positions.set(id, left);
      const releaseLeft = parseFloat(element.dataset.dragReleaseLeft ?? "");
      delete element.dataset.dragReleaseLeft;
      const old = Number.isFinite(releaseLeft) ? releaseLeft : previous.current?.get(id);
      const transform = getComputedStyle(element).transform;
      const currentX = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
      animations.current.get(element)?.cancel();
      animations.current.delete(element);
      if (previous.current === null || element.classList.contains("is-dragging")) continue;
      const fresh = old === undefined;
      const delta = fresh ? 3 : old - left + currentX;
      if (!fresh && Math.abs(delta) < 0.5) continue;
      const offset = dragging || wasDragging.current || Number.isFinite(releaseLeft) ? delta : Math.max(-24, Math.min(24, delta));
      const animation = element.animate([
        { transform: `translateX(${offset}px)`, ...(fresh ? { opacity: 0 } : {}) },
        { transform: "translateX(0)", ...(fresh ? { opacity: 1 } : {}) },
      ], { duration, easing: "cubic-bezier(0.2, 0, 0, 1)" });
      animations.current.set(element, animation);
      animation.onfinish = () => { if (animations.current.get(element) === animation) animations.current.delete(element); };
    }
    for (const [element, animation] of animations.current) {
      if (!element.isConnected) { animation.cancel(); animations.current.delete(element); }
    }
    previous.current = positions;
    wasDragging.current = dragging;
  }, [layoutKey, stripRef, dragging]);
  useLayoutEffect(() => () => {
    for (const animation of animations.current.values()) animation.cancel();
    animations.current.clear();
  }, []);
}
