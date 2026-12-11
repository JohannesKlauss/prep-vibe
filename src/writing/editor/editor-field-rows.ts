import { EditorSelection, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const sameRowTolerance = 5;

function fieldsOnLine(view: EditorView, position: number) {
  const { node } = view.domAtPos(position);
  const element = node instanceof Element ? node : node.parentElement;

  return (
    element?.closest(".cm-line")?.querySelectorAll(".note-field-label, .note-field-value") ?? []
  );
}

function center(bounds: Pick<DOMRect, "top" | "bottom">) {
  return (bounds.top + bounds.bottom) / 2;
}

function caretInField(view: EditorView, field: Element, bounds: DOMRect, goal: number) {
  const x = Math.max(bounds.left + 1, Math.min(goal, bounds.right - 1));
  const hit = field.ownerDocument.caretRangeFromPoint?.(x, center(bounds));

  if (!hit || !field.contains(hit.startContainer)) return;

  const { startContainer: node, startOffset: offset } = hit;
  const assoc = node instanceof Text && offset === node.length ? -1 : 1;

  return EditorSelection.cursor(
    view.posAtDOM(node, offset),
    assoc,
    undefined,
    goal - view.contentDOM.getBoundingClientRect().left,
  );
}

function* fieldRects(view: EditorView, fields: Iterable<Element>) {
  const range = view.dom.ownerDocument.createRange();

  for (const field of fields) {
    range.selectNodeContents(field);

    for (const bounds of range.getClientRects()) {
      if (bounds.width > 2) yield { field, bounds };
    }
  }
}

type VerticalFieldMove = {
  goal: number;
  distanceFromStart: (bounds: Pick<DOMRect, "top" | "bottom">) => number;
  defaultDistance: number;
};

type FieldPosition = { vertical: number; horizontal: number };

function closerField(next: FieldPosition, previous: FieldPosition | undefined) {
  if (!previous) return true;

  const difference = next.vertical - previous.vertical;

  return Math.abs(difference) <= sameRowTolerance
    ? next.horizontal < previous.horizontal
    : difference < 0;
}

function nearestFieldCaret(view: EditorView, fields: Iterable<Element>, move: VerticalFieldMove) {
  let nearest: FieldPosition | undefined;
  let result: SelectionRange | undefined;

  for (const { field, bounds } of fieldRects(view, fields)) {
    const vertical = move.distanceFromStart(bounds);
    const horizontal = Math.max(bounds.left - move.goal, move.goal - bounds.right, 0);

    if (vertical <= sameRowTolerance || vertical >= move.defaultDistance - sameRowTolerance) {
      continue;
    }

    const position = { vertical, horizontal };

    if (!closerField(position, nearest)) continue;

    const candidate = caretInField(view, field, bounds, move.goal);

    if (!candidate) continue;

    nearest = position;
    result = candidate;
  }

  return result;
}

export function moveVerticallyThroughFields(
  view: EditorView,
  start: SelectionRange,
  forward: boolean,
) {
  const normal = view.moveVertically(start, forward);
  const fields = new Set([...fieldsOnLine(view, start.head), ...fieldsOnLine(view, normal.head)]);

  if (!fields.size) return normal;

  const origin = view.coordsAtPos(start.head, start.assoc || 1);
  const target = view.coordsAtPos(normal.head, normal.assoc || 1);

  if (!origin || !target) return normal;

  const contentLeft = view.contentDOM.getBoundingClientRect().left;
  const goal = contentLeft + (start.goalColumn ?? origin.left - contentLeft);
  const direction = forward ? 1 : -1;

  const distanceFromStart = (bounds: Pick<DOMRect, "top" | "bottom">) =>
    (center(bounds) - center(origin)) * direction;

  return (
    nearestFieldCaret(view, fields, {
      goal,
      distanceFromStart,
      defaultDistance: distanceFromStart(target),
    }) ?? normal
  );
}
