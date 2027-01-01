import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import type { ChatItem } from "./useAiChat";

function excerpt(text: string) {
  return text.slice(0, 480).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*#~]+/g, "").replace(/\s+/g, " ").trim();
}

interface HistoryProps {
  turns: ChatItem[][];
  running: boolean;
  children: ReactNode;
}

export function ChatHistory({ turns, running, children }: HistoryProps) {
  const body = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const anchors = useRef<HTMLElement[]>([]);
  const selectedTop = useRef<number | null>(null);
  const questions = turns.filter(turn => turn[0]?.type === "user");
  const count = questions.length;
  const [showLatest, setShowLatest] = useState(false);
  const [current, setCurrent] = useState(count - 1);
  const [preview, setPreview] = useState<{ index: number; top: number } | null>(null);
  const shown = preview && questions[preview.index];
  const answer = shown?.find(item => item.type === "assistant" && item.final);
  const question = shown?.[0];

  function syncBottom(list: HTMLDivElement) {
    const atBottom = list.scrollHeight - list.clientHeight - list.scrollTop < 3;
    setShowLatest(!atBottom);
    if (atBottom) follow.current = true;
    return atBottom;
  }

  function goToLatest() {
    follow.current = true;
    selectedTop.current = null;
    setPreview(null);
    setCurrent(count - 1);
    const list = body.current!;
    list.scrollTop = list.scrollHeight;
    setShowLatest(false);
  }

  function trackScroll() {
    const list = body.current!;
    const atBottom = syncBottom(list);
    if (selectedTop.current !== null && Math.abs(selectedTop.current - list.scrollTop) < 1) return;
    selectedTop.current = null;
    follow.current = atBottom;
    if (follow.current) {
      setCurrent(count - 1);
      return;
    }
    const top = list.getBoundingClientRect().top + 24;
    const nodes = anchors.current;
    let index = 0;
    let end = nodes.length;
    while (index + 1 < end) {
      const middle = Math.floor((index + end) / 2);
      if (nodes[middle].getBoundingClientRect().top <= top) index = middle;
      else end = middle;
    }
    setCurrent(index);
  }

  useLayoutEffect(goToLatest, [count]);

  useLayoutEffect(() => {
    const list = body.current!;
    anchors.current = Array.from(list.querySelectorAll<HTMLElement>("[data-question]"));
    if (follow.current) list.scrollTop = list.scrollHeight;
    syncBottom(list);
  }, [turns, running]);

  useLayoutEffect(() => {
    const list = body.current!;
    const messages = list.querySelector(".ai-chat__messages");
    if (!messages) return;
    const observer = new ResizeObserver(entries => {
      if (follow.current && (running || entries.some(entry => entry.target === list))) {
        list.scrollTop = list.scrollHeight;
      }
      syncBottom(list);
    });
    observer.observe(list);
    observer.observe(messages);
    return () => observer.disconnect();
  }, [running, count > 0]);

  useLayoutEffect(() => {
    const nav = rail.current;
    const mark = nav?.children[current] as HTMLElement | undefined;
    if (!nav || !mark) return;
    const reveal = () => {
      if (mark.offsetTop < nav.scrollTop) nav.scrollTop = mark.offsetTop;
      else if (mark.offsetTop + mark.offsetHeight > nav.scrollTop + nav.clientHeight)
        nav.scrollTop = mark.offsetTop + mark.offsetHeight - nav.clientHeight;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [current, count]);

  function jump(index: number) {
    const list = body.current!;
    const turn = anchors.current[index];
    if (!turn) return;
    list.scrollTop += turn.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
    selectedTop.current = list.scrollTop;
    follow.current = syncBottom(list);
    setCurrent(index);
    setPreview(null);
  }

  function show(index: number, button: HTMLButtonElement) {
    const bounds = body.current!.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    setPreview({index, top: Math.max(0, Math.min(bounds.height - 124, rect.top + rect.height / 2 - bounds.top - 62))});
  }

  return <div className="ai-chat__history">
    {count > 0 && <nav className="ai-turn-rail" ref={rail} aria-label={`对话轮次，共 ${count} 轮`}
      onMouseLeave={() => setPreview(null)} onScroll={event => {
        const focused = document.activeElement;
        if (preview && event.currentTarget.children[preview.index] === focused && focused instanceof HTMLButtonElement) {
          show(preview.index, focused);
        } else setPreview(null);
      }}>
      {questions.map(([prompt], index) =>
        <button type="button" key={prompt.id} className="ai-turn-mark"
          aria-label={`第 ${index + 1} 轮，共 ${count} 轮`} aria-current={current === index ? "step" : undefined}
          tabIndex={index === current ? 0 : -1}
          onMouseEnter={e => show(index, e.currentTarget)}
          onFocus={e => show(index, e.currentTarget)} onBlur={() => setPreview(null)}
          onClick={() => jump(index)}
          onKeyDown={event => {
            if (event.key === "Escape") { setPreview(null); return; }
            const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = rail.current?.children[next] as HTMLButtonElement | undefined;
            target?.focus();
          }} />)}
    </nav>}
    {preview && question?.type === "user" && <div className="ai-turn-preview" role="tooltip" style={{top:preview.top}}>
      <div><strong>{excerpt(question.text)}</strong><span>{preview.index + 1} / {count}</span></div>
      <p>{answer?.type === "assistant" ? excerpt(answer.text) :
        running && preview.index === count - 1 ? "正在回复…" : "本轮未生成最终答复。"}</p>
    </div>}
    <div className="ai-chat__body" ref={body} onScroll={trackScroll}>{children}</div>
    {count > 0 && showLatest && <IconButton className="ai-chat__latest" label="回到最新对话" onClick={goToLatest}>
      <Icon name="arrowUp" width="18" height="18" />
    </IconButton>}
  </div>;
}
