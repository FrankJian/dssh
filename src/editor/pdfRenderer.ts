import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = new URL(import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : "/pdfjs/", window.location.href).href;

export function loadPdf(data: Uint8Array) {
  return getDocument({
    data,
    cMapUrl: assets + "cmaps/",
    standardFontDataUrl: assets + "standard_fonts/",
    wasmUrl: assets + "wasm/",
    iccUrl: assets + "iccs/",
    enableXfa: false,
    disableWorkerRendering: true,
    canvasMaxAreaInBytes: 64 * 1024 * 1024,
    verbosity: 0,
  });
}
