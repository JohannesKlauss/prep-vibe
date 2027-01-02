import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { renderTextLayer } from "./pdf-text-layer";

export type PdfInspection = "valid" | "unreadable" | "password-required";

type PdfLoadFailure = Exclude<PdfInspection, "valid">;

export type PdfRenderOutcome = "rendered" | "cancelled" | "failed";

interface PageTarget {
  canvas: HTMLCanvasElement;
  textHost?: HTMLElement;
}

type PdfPaint = (
  page: number,
  target: PageTarget,
  width: number,
  signal: AbortSignal,
) => Promise<PdfRenderOutcome>;

export interface PdfDocument {
  readonly pageCount: number;
  readonly renderPage: PdfPaint;
  readonly renderThumbnail: PdfPaint;
}

const maxCanvasDimension = 8192;
const maxCanvasPixels = 8 * 1024 * 1024;

function renderViewport(page: PDFPageProxy, cssWidth: number) {
  const original = page.getViewport({ scale: 1 });
  const density = Math.min(window.devicePixelRatio || 1, 2);

  const scale = Math.min(
    (cssWidth * density) / original.width,
    maxCanvasDimension / Math.max(original.width, original.height),
    Math.sqrt(maxCanvasPixels / (original.width * original.height)),
  );

  return page.getViewport({ scale });
}

function paintDocument(document: PDFDocumentProxy, engine: typeof import("pdfjs-dist")): PdfPaint {
  return async function renderPage(pageNumber, { canvas, textHost }, cssWidth, signal) {
    if (signal.aborted) return "cancelled";

    let task: RenderTask | undefined;
    const buffer = canvas.ownerDocument.createElement("canvas");
    const cancel = () => task?.cancel();
    signal.addEventListener("abort", cancel, { once: true });

    try {
      const page = await document.getPage(pageNumber);

      if (signal.aborted) return "cancelled";

      const viewport = renderViewport(page, cssWidth);
      buffer.width = Math.max(1, Math.floor(viewport.width));
      buffer.height = Math.max(1, Math.floor(viewport.height));
      task = page.render({ canvas: buffer, viewport });
      await task.promise;

      if (signal.aborted) return "cancelled";

      canvas.width = buffer.width;
      canvas.height = buffer.height;
      const context = canvas.getContext("2d");

      if (!context) return "failed";

      context.drawImage(buffer, 0, 0);

      if (textHost) void renderTextLayer({ engine, page, host: textHost, cssWidth, signal });

      return "rendered";
    } catch {
      return signal.aborted ? "cancelled" : "failed";
    } finally {
      signal.removeEventListener("abort", cancel);
      buffer.width = 0;
      buffer.height = 0;
    }
  };
}

function pdfDocument(source: PDFDocumentProxy, engine: typeof import("pdfjs-dist")): PdfDocument {
  let thumbnails = Promise.resolve<PdfRenderOutcome>("cancelled");

  const render = paintDocument(source, engine);

  return {
    pageCount: source.numPages,
    renderPage: render,
    renderThumbnail(page, target, width, signal) {
      thumbnails = thumbnails.then(() => render(page, target, width, signal));

      return thumbnails;
    },
  };
}

async function pdfEngine() {
  if (import.meta.env.SSR) return import("pdfjs-dist/legacy/build/pdf.mjs");

  const [engine, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);

  engine.GlobalWorkerOptions.workerSrc = worker.default;

  return engine;
}

function assetUrl(directory: string): string {
  const base = import.meta.env.DEV ? "node_modules/pdfjs-dist/" : "pdfjs/";

  return new URL(`${import.meta.env.BASE_URL}${base}${directory}/`, window.location.href).href;
}

async function openPdf<Document>(
  bytes: ArrayBuffer,
  prepare: (
    document: PDFDocumentProxy,
    engine: typeof import("pdfjs-dist"),
  ) => Document | Promise<Document>,
) {
  const engine = await pdfEngine();

  const task = engine.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: import.meta.env.SSR ? undefined : assetUrl("cmaps"),
    standardFontDataUrl: import.meta.env.SSR ? undefined : assetUrl("standard_fonts"),
    wasmUrl: import.meta.env.SSR ? undefined : assetUrl("wasm"),
    useWasm: false,
    useSystemFonts: true,
    maxImageSize: 64 * 1024 * 1024,
  });

  let disposal: Promise<void> | undefined;

  const ready = task.promise
    .then((document) =>
      document.numPages > 0 ? prepare(document, engine) : ("unreadable" as const),
    )
    .catch((reason): PdfLoadFailure =>
      reason instanceof engine.PasswordException ? "password-required" : "unreadable",
    );

  return {
    ready,
    dispose: () => (disposal ??= task.destroy().catch(() => undefined)),
  };
}

export function loadPdf(bytes: ArrayBuffer) {
  return openPdf(bytes, pdfDocument);
}

async function containsMissingGlyphs(document: PDFDocumentProxy, signal: AbortSignal) {
  for (let number = 1; number <= document.numPages; number++) {
    if (signal.aborted) return false;

    const page = await document.getPage(number);
    const { items } = await page.getTextContent();

    if (items.some((item) => "str" in item && item.str.includes("\0"))) return true;
  }

  return false;
}

export async function readPdfPageMap(
  bytes: ArrayBuffer,
  ids: readonly string[],
  signal: AbortSignal,
) {
  const task = await openPdf(bytes, async (document) => {
    const destinations = new Map<string, number>();

    for (const id of ids) {
      if (signal.aborted) return;

      const location = await document.getDestination(id);

      if (!location) return;

      const [reference] = location;

      const index = Number.isInteger(reference)
        ? Number(reference)
        : await document.getPageIndex(reference);

      destinations.set(id, index + 1);
    }

    const hasMissingGlyphs = await containsMissingGlyphs(document, signal);

    return { destinations, hasMissingGlyphs };
  });

  const dispose = () => void task.dispose();

  signal.addEventListener("abort", dispose, { once: true });

  try {
    if (signal.aborted) return;

    const result = await task.ready;

    if (result === "password-required" || result === "unreadable") return;

    return result;
  } finally {
    signal.removeEventListener("abort", dispose);
    await task.dispose();
  }
}

export async function inspectPdf(bytes: ArrayBuffer): Promise<PdfInspection> {
  try {
    const task = await openPdf(bytes, async (document): Promise<"valid"> => {
      await document.getPage(1);

      return "valid";
    });

    try {
      return await task.ready;
    } finally {
      await task.dispose();
    }
  } catch {
    return "unreadable";
  }
}
