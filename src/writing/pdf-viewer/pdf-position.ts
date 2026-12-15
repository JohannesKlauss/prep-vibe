export type PdfPosition = Readonly<{ page: number; zoom: number }>;

export type PdfViewIntent = { kind: "page"; page: number } | { kind: "zoom"; scale: number };

export const initialPdfPosition: PdfPosition = { page: 1, zoom: 1 };
export const minimumPdfZoom = 0.5;
export const maximumPdfZoom = 2.5;

export function updatePdfPosition(
  position: PdfPosition,
  pageCount: number,
  intent: PdfViewIntent,
): PdfPosition {
  if (intent.kind === "page" && Number.isSafeInteger(intent.page)) {
    return { page: Math.min(pageCount, Math.max(1, intent.page)), zoom: position.zoom };
  }

  if (intent.kind === "zoom" && Number.isFinite(intent.scale)) {
    return {
      page: position.page,
      zoom: Math.min(maximumPdfZoom, Math.max(minimumPdfZoom, intent.scale)),
    };
  }

  return position;
}

export function thumbnailPages(page: number, pageCount: number): number[] {
  const count = Math.min(pageCount, 12);
  const first = Math.max(1, Math.min(page - 5, pageCount - count + 1));

  return Array.from({ length: count }, (_, index) => first + index);
}
