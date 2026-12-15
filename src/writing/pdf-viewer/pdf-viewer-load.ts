import { Result } from "@praha/byethrow";
import type { PdfError } from "../../workspace/campaign-pdf-store";
import { loadPdf, type PdfDocument } from "./pdf-document";

export type PdfViewerState =
  | { kind: "loading" }
  | { kind: "ready"; document: PdfDocument }
  | { kind: "failed"; message: string };

type ReadPdf = () => Result.ResultAsync<ArrayBuffer, PdfError>;

type ShowPdf = (state: PdfViewerState) => void;

let previous = Promise.resolve();
const unreadable = "Prep Vibe couldn’t open this PDF.";

async function displayDocument(bytes: ArrayBuffer, show: ShowPdf, signal: AbortSignal) {
  const task = await loadPdf(bytes);
  let close = () => {};

  const closed = new Promise<void>((resolve) => {
    close = resolve;
    signal.addEventListener("abort", close, { once: true });
  });

  try {
    if (signal.aborted) return;

    const document = await Promise.race([task.ready, closed]);

    if (document === undefined || signal.aborted) return;

    if (document === "password-required") {
      show({ kind: "failed", message: "This PDF requires a password." });
    } else if (document === "unreadable") {
      show({ kind: "failed", message: unreadable });
    } else {
      show({ kind: "ready", document });
      await closed;
    }
  } finally {
    signal.removeEventListener("abort", close);
    await task.dispose();
  }
}

async function openViewer(read: ReadPdf, show: ShowPdf, signal: AbortSignal) {
  if (signal.aborted) return;

  try {
    const result = await read();

    if (signal.aborted) return;

    if (Result.isFailure(result)) {
      show({ kind: "failed", message: result.error.message });

      return;
    }

    await displayDocument(result.value, show, signal);
  } catch {
    if (!signal.aborted) show({ kind: "failed", message: unreadable });
  }
}

export function showPdf(read: ReadPdf, show: ShowPdf) {
  const controller = new AbortController();
  previous = previous.then(() => openViewer(read, show, controller.signal));

  return () => controller.abort();
}
