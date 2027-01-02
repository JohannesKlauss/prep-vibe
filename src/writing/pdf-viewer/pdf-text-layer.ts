import type { PDFPageProxy } from "pdfjs-dist";

interface TextLayerRequest {
  engine: typeof import("pdfjs-dist");
  page: PDFPageProxy;
  host: HTMLElement;
  cssWidth: number;
  signal: AbortSignal;
}

export async function renderTextLayer({ engine, page, host, cssWidth, signal }: TextLayerRequest) {
  const { ownerDocument } = host;
  const container = ownerDocument.createElement("div");

  try {
    const viewport = page.getViewport({ scale: cssWidth / page.getViewport({ scale: 1 }).width });
    container.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));

    const layer = new engine.TextLayer({
      container,
      viewport,
      textContentSource: page.streamTextContent(),
    });

    const cancel = () => layer.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    await layer.render().finally(() => signal.removeEventListener("abort", cancel));

    if (signal.aborted) return;

    ownerDocument.addEventListener(
      "copy",
      (event) => {
        const selection = ownerDocument.getSelection();

        if (!selection || !event.clipboardData) return;

        if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) {
          return;
        }

        const text = selection.toString();

        if (!text) return;

        event.clipboardData.setData(
          "text/plain",
          engine.normalizeUnicode(text).replaceAll("\0", ""),
        );
        event.preventDefault();
      },
      { signal },
    );
    host.replaceChildren(container);
  } catch {
    return;
  }
}
