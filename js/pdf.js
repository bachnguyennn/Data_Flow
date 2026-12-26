// pdf.js — loads the vendored pdf.js once, with its worker, for every way a PDF arrives.
let pdfjs = null;

export async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import("../vendor/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
  }
  return pdfjs;
}
