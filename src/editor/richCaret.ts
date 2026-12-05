import type { Editor } from "@tiptap/core";

/** Paint only the insertion bar; the browser still owns selection and IME. */
export function attachRichCaret(editor: Editor, scroller: HTMLElement) {
  const dom = editor.view.dom;
  const caret = document.createElement("span");
  caret.className = "editor-rich-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.hidden = true;
  scroller.append(caret);
  dom.classList.add("editor-rich-custom-caret");
  let frame = 0;
  let composing = false;
  let disposed = false;
  function update() {
    frame = 0;
    caret.hidden = true;
    if (disposed || editor.isDestroyed || composing || editor.view.composing || !editor.isEditable || !editor.view.hasFocus() || !document.hasFocus()) return;
    const selection = editor.state.selection;
    if (!selection.empty || !selection.$from.parent.inlineContent) return;
    try {
      const point = editor.view.coordsAtPos(selection.from);
      const bounds = scroller.getBoundingClientRect();
      if (point.bottom <= bounds.top || point.top >= bounds.bottom || point.left < bounds.left || point.left >= bounds.right) return;
      const node = document.getSelection()?.focusNode;
      const element = node instanceof Element ? node : node?.parentElement;
      const size = parseFloat(getComputedStyle(element ?? dom).fontSize);
      const height = Math.min(point.bottom - point.top, Math.round(size * 1.2));
      caret.style.height = `${height}px`;
      caret.style.left = `${point.left - bounds.left + scroller.scrollLeft - scroller.clientLeft}px`;
      caret.style.top = `${point.top - bounds.top + scroller.scrollTop - scroller.clientTop + (point.bottom - point.top - height) / 2}px`;
      caret.hidden = false;
    } catch { /* A transaction can temporarily detach the selected node. */ }
  }
  function schedule() { if (!frame && !disposed) frame = requestAnimationFrame(update); }
  function startComposition() { composing = true; caret.hidden = true; dom.classList.add("is-composing"); }
  function endComposition() { composing = false; dom.classList.remove("is-composing"); schedule(); }
  editor.on("transaction", schedule); editor.on("focus", schedule); editor.on("blur", schedule); editor.on("update", schedule);
  document.addEventListener("selectionchange", schedule);
  dom.addEventListener("compositionstart", startComposition);
  dom.addEventListener("compositionend", endComposition);
  scroller.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule); window.addEventListener("blur", schedule); window.addEventListener("focus", schedule);
  const observer = new ResizeObserver(schedule); observer.observe(dom); observer.observe(scroller);
  schedule();
  return () => {
    disposed = true; cancelAnimationFrame(frame); observer.disconnect();
    editor.off("transaction", schedule); editor.off("focus", schedule); editor.off("blur", schedule); editor.off("update", schedule);
    document.removeEventListener("selectionchange", schedule);
    dom.removeEventListener("compositionstart", startComposition);
    dom.removeEventListener("compositionend", endComposition);
    scroller.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule); window.removeEventListener("blur", schedule); window.removeEventListener("focus", schedule);
    dom.classList.remove("editor-rich-custom-caret", "is-composing"); caret.remove();
  };
}
