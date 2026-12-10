import type { PreviewRequest } from "./note-link-hover";

const gap = 7;
const inset = 10;

function anchorRect({ link, trigger }: PreviewRequest) {
  const lines = link.getClientRects();

  return lines[trigger.kind === "pointer" ? trigger.line : 0] ?? lines[0];
}

function visibleAnchor(request: PreviewRequest, pane?: HTMLElement) {
  const viewport = request.link.closest(".cm-scroller, .note-preview") ?? pane;
  const bounds = viewport?.getBoundingClientRect();
  const anchor = anchorRect(request);

  if (!anchor || !bounds) return undefined;

  return anchor.bottom > bounds.top && anchor.top < bounds.bottom ? { anchor, bounds } : undefined;
}

function cardSide(anchor: DOMRect, bounds: DOMRect, desired: number) {
  const above = anchor.top - bounds.top - gap - inset;
  const below = bounds.bottom - anchor.bottom - gap - inset;
  const flip = below < desired && above > below;

  return { flip, height: Math.min(desired, flip ? above : below) };
}

export function placeNoteLinkPreview(
  element: HTMLElement,
  request: PreviewRequest,
  pane?: HTMLElement,
) {
  const position = visibleAnchor(request, pane);

  if (!position) return false;

  const { anchor, bounds } = position;
  element.style.maxWidth = `${Math.max(0, bounds.width - 2 * inset)}px`;
  const content = element.firstElementChild;
  const desired = Math.min(content?.scrollHeight ?? 0, 222);
  const { flip, height } = cardSide(anchor, bounds, desired);

  if (height <= 0) return false;

  const x = Math.max(
    bounds.left + inset,
    Math.min(anchor.left, bounds.right - element.offsetWidth - inset),
  );

  element.dataset.side = flip ? "above" : "below";
  element.style.setProperty("--available-height", `${height}px`);

  const y = flip ? anchor.top - gap - element.offsetHeight : anchor.bottom + gap;
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
  element.style.visibility = "visible";

  return true;
}
