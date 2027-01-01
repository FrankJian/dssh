import { useLayoutEffect, useRef, useState } from "react";

const key = "dssh.ai.composerHeight";
const min = 56;

export function ComposerResize({ draft }: { draft: string }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min ? saved : 0;
  });
  const [size, setSize] = useState({ height: min, max: min });

  useLayoutEffect(() => {
    const surface = handle.current!.parentElement!;
    const composer = surface.parentElement!;
    const chat = surface.closest<HTMLElement>(".ai-chat")!;
    const input = surface.querySelector<HTMLElement>(".ai-chat__input")!;
    const body = chat.querySelector<HTMLElement>(".ai-chat__body")!;
    const measure = () => {
      if (!input.isConnected || !chat.clientHeight) return;
      const split = getComputedStyle(chat).display === "grid";
      const chrome = composer.offsetHeight - input.offsetHeight;
      const available = split
        ? composer.clientHeight - (surface.offsetHeight - input.offsetHeight)
          - parseFloat(getComputedStyle(composer).paddingBlockStart)
          - parseFloat(getComputedStyle(composer).paddingBlockEnd)
        : chat.getBoundingClientRect().bottom - body.getBoundingClientRect().top - chrome - 64;
      const max = Math.max(min, Math.floor(available));
      const before = input.scrollTop;
      if (!preferred && !split) input.style.height = "0px";
      const height = Math.min(max, preferred || (split ? max : Math.max(min, Math.min(input.scrollHeight, 212))));
      input.style.height = height + "px";
      input.scrollTop = before;
      setSize(old => old.height === height && old.max === max ? old : {height, max});
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(chat);
    observer.observe(surface);
    observer.observe(body);
    observer.observe(composer);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [draft, preferred]);

  function change(value: number) {
    const next = value === 0 ? 0 : Math.min(size.max, Math.max(min, Math.round(value)));
    setPreferred(next);
    if (!drag.current) localStorage.setItem(key, String(next));
  }

  return <div className="ai-composer-resize" ref={handle} role="separator" tabIndex={0}
    aria-label="调整输入框高度" aria-orientation="horizontal"
    aria-valuemin={min} aria-valuemax={size.max} aria-valuenow={size.height}
    title="上下拖动调整输入框高度，双击恢复自动高度"
    onDoubleClick={() => change(0)}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { y: event.clientY, height: size.height };
    }}
    onPointerMove={event => {
      if (drag.current) change(Math.max(min, drag.current.height + drag.current.y - event.clientY));
    }}
    onLostPointerCapture={() => {
      drag.current = null;
      localStorage.setItem(key, String(preferred));
    }}
    onKeyDown={event => {
      const step = event.shiftKey ? 40 : 20;
      const target = {ArrowUp: size.height + step, ArrowDown: size.height - step,
        Home: min, End: size.max, Enter: 0}[event.key];
      if (target === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      change(target);
    }} />;
}
