import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { EditorFileError } from "../services/editorService";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import type { EditorFileProvider } from "./fileProvider";

interface PdfProps { path: string; provider: EditorFileProvider; enabled: boolean }

function previewError(error: unknown) {
  if (error instanceof EditorFileError) {
    if (["editor_large_file", "editor_too_large"].includes(error.code)) return "PDF 超过 20 MiB，无法预览。";
    if (error.code === "editor_pdf_format") return "文件不是有效的 PDF。";
    return "无法读取 PDF，请检查文件权限或连接后重试。";
  }
  if (error instanceof Error && error.name === "PasswordException") return "此 PDF 需要密码，暂不支持预览。";
  return "无法预览 PDF，请检查文件是否完整。";
}

export function EditorPdfPreview({ enabled, ...props }: PdfProps) {
  const [attempt, setAttempt] = useState(0);
  if (!enabled) return <div className="editor-pdf-status" role="status">PDF 预览已暂停</div>;
  return <PdfView key={attempt} {...props} reload={() => setAttempt(n => n + 1)} />;
}

function PdfView({ path, provider, reload }: Omit<PdfProps, "enabled"> & { reload: () => void }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<number | null>(null);
  const [scale, setScale] = useState(100);
  const [width, setWidth] = useState(0);
  const [busy, setBusy] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let task: PDFDocumentLoadingTask | undefined;
    viewport.current?.focus({ preventScroll: true });
    void Promise.all([import("./pdfRenderer"), provider.pdf(path)]).then(async ([renderer, data]) => {
      if (!alive) return;
      task = renderer.loadPdf(data);
      const doc = await task.promise;
      if (alive) setPdf(doc);
    }).catch(reason => { if (alive) setError(previewError(reason)); });
    return () => {
      alive = false;
      void task?.destroy().catch(() => {});
    };
  }, [provider, path]);

  useEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitWidth = zoom === null ? width : 0;
  useEffect(() => {
    const host = sheet.current;
    if (!host || !pdf || (!fitWidth && zoom === null)) return;
    let alive = true;
    let render: RenderTask | undefined;
    setBusy(true);
    void pdf.getPage(page).then(async source => {
      if (!alive) return;
      const base = source.getViewport({ scale: 96 / 72 });
      const factor = zoom === null ? fitWidth / base.width : zoom / 100;
      const view = source.getViewport({ scale: factor * 96 / 72 });
      const { width: w, height: h } = view;
      if (![w, h].every(value => Number.isFinite(value) && value > 0 && value <= 100_000)) {
        throw new Error("Invalid PDF dimensions");
      }
      // Bound the backing store independently of CSS zoom and display DPI.
      const ratio = Math.min(window.devicePixelRatio, 8192 / w, 8192 / h, Math.sqrt(12_000_000 / (w * h)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(w * ratio));
      canvas.height = Math.max(1, Math.floor(h * ratio));
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "PDF 第 " + page + " 页");
      render = source.render({ canvas, viewport: view, transform: [ratio, 0, 0, ratio, 0, 0] });
      try {
        await render.promise;
        if (!alive) return;
        host.replaceChildren(canvas);
        setScale(Math.round(factor * 100));
        setBusy(false);
      } finally {
        source.cleanup();
      }
    }).catch(reason => { if (alive) setError(previewError(reason)); });
    return () => { alive = false; render?.cancel(); };
  }, [pdf, page, zoom, fitWidth]);

  function go(value: number) {
    if (!pdf || !Number.isInteger(value) || value < 1 || value > pdf.numPages || value === page) return;
    viewport.current?.scrollTo(0, 0);
    sheet.current?.replaceChildren();
    setPage(value);
  }
  const resize = (step: number) => setZoom(Math.max(25, Math.min(400, scale + step)));

  return <section className="editor-pdf" aria-label="PDF 预览">
    {pdf && !error && <div className="editor-pdf__toolbar" role="group" aria-label="PDF 工具栏">
      <div>
        <IconButton label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}><Icon name="arrowLeft" /></IconButton>
        <input aria-label="PDF 页码" key={page} defaultValue={page} inputMode="numeric"
          onFocus={event => event.currentTarget.select()}
          onBlur={event => { go(Number(event.currentTarget.value)); event.currentTarget.value = String(page); }}
          onKeyDown={event => {
            if (event.key === "Escape") event.currentTarget.value = String(page);
            if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); viewport.current?.focus(); }
          }} />
        <span>/ {pdf.numPages}</span>
        <IconButton label="下一页" disabled={page >= pdf.numPages} onClick={() => go(page + 1)}><Icon name="arrowRight" /></IconButton>
      </div>
      <div>
        <IconButton label="缩小 PDF" disabled={scale <= 25} onClick={() => resize(-25)}><Icon name="minus" /></IconButton>
        <Button variant="ghost" title="恢复原始大小" onClick={() => setZoom(100)}>{scale}%</Button>
        <IconButton label="放大 PDF" disabled={scale >= 400} onClick={() => resize(25)}><Icon name="plus" /></IconButton>
      </div>
      <div>
        <Button variant="ghost" aria-pressed={zoom === null} onClick={() => setZoom(null)}>适应宽度</Button>
        <IconButton label="重新加载 PDF" onClick={reload}><Icon name="refreshCw" /></IconButton>
      </div>
    </div>}
    <div className="editor-pdf__viewport" tabIndex={0} ref={viewport} aria-label="PDF 页面" aria-busy={busy && !error}
      onKeyDown={event => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          go(page + (event.key === "ArrowRight" ? 1 : -1));
        }
      }}>
      {error ? <div className="editor-pdf-status" role="alert">{error}<Button onClick={reload}>重试</Button></div>
        : <div className="editor-pdf__sheet" ref={sheet} />}
      {!error && busy && <div className="editor-pdf-status" role="status">正在加载 PDF…</div>}
    </div>
  </section>;
}
