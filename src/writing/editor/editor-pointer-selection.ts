import { EditorSelection, type EditorState, type SelectionRange } from "@codemirror/state";
import { EditorView, type MouseSelectionStyle } from "@codemirror/view";
import { readPfmProjection } from "./editor-pfm-state";
import { fieldPartAt } from "../../authoring/pfm/pfm-field-positions";

const fieldTextSelector = ".note-field-label, .note-field-value";

type PointerPosition = { pos: number; assoc: -1 | 1 };

function fieldTextTarget(event: MouseEvent) {
  return event.target instanceof Element ? event.target.closest(fieldTextSelector) : null;
}

function fieldPointerPosition(view: EditorView, event: MouseEvent): PointerPosition {
  const field = fieldTextTarget(event);
  const { clientX: x, clientY: y } = event;
  // Use the glyph position inside the field's layout box.
  const hit = field && field.ownerDocument.caretRangeFromPoint?.(x, y);

  if (hit && field.contains(hit.startContainer)) {
    const { startContainer: node, startOffset: offset } = hit;
    const atEnd = node instanceof Text && offset === node.length;

    return { pos: view.posAtDOM(node, offset), assoc: atEnd ? -1 : 1 };
  }

  return view.posAndSideAtCoords({ x, y }, false);
}

function draggedFieldRange(from: SelectionRange, to: SelectionRange) {
  if (from.eq(to)) {
    return to;
  }

  return to.from < from.from
    ? EditorSelection.range(from.to, to.from)
    : EditorSelection.range(from.from, to.to);
}

function fieldRangeAt(state: EditorState, { pos, assoc }: PointerPosition, clicks: number) {
  const cursor = EditorSelection.cursor(pos, assoc);

  if (clicks >= 3) {
    const part = fieldPartAt(readPfmProjection(state), pos);

    return part ? EditorSelection.undirectionalRange(part.fromUtf16, part.toUtf16) : cursor;
  }

  return clicks === 2 ? (state.wordAt(pos) ?? cursor) : cursor;
}

function fieldClickRange(view: EditorView, event: MouseEvent): MouseSelectionStyle | null {
  if (event.button !== 0 || !fieldTextTarget(event)) {
    return null;
  }

  let start = fieldPointerPosition(view, event);
  let selection = view.state.selection;

  const rangeAt = (point: PointerPosition) => fieldRangeAt(view.state, point, event.detail);

  return {
    get(current, extend, multiple) {
      const from = rangeAt(start);
      const to = rangeAt(fieldPointerPosition(view, current));

      if (extend) {
        return selection.replaceRange(selection.main.extend(to.from, to.to, to.assoc));
      }

      const range = draggedFieldRange(from, to);

      return multiple ? selection.addRange(range) : EditorSelection.create([range]);
    },
    update(update) {
      if (update.docChanged) {
        start = { ...start, pos: update.changes.mapPos(start.pos) };
        selection = selection.map(update.changes);
      }
    },
  };
}

export const pointerSelection = EditorView.mouseSelectionStyle.of(fieldClickRange);
