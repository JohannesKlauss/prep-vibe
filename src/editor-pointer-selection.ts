import { EditorSelection, type EditorState, type SelectionRange } from "@codemirror/state";
import { EditorView, type MouseSelectionStyle } from "@codemirror/view";
import { readPfmProjection } from "./editor-pfm-state";
import { fieldPartAt } from "./pfm-field-positions";

const fieldTextSelector = ".note-field-label, .note-field-value";
const headingSelector = ".cm-line.note-heading";

type PointerPosition = { pos: number; assoc: -1 | 1 };

function pointerTextTarget(event: MouseEvent) {
  return event.target instanceof Element
    ? event.target.closest(`${fieldTextSelector}, ${headingSelector}`)
    : null;
}

function pointerPosition(view: EditorView, event: MouseEvent): PointerPosition {
  const target = pointerTextTarget(event);
  const { clientX: x, clientY: y } = event;
  // Use the native glyph position inside the target's layout box.
  const hit = target && target.ownerDocument.caretRangeFromPoint?.(x, y);

  if (hit && target.contains(hit.startContainer)) {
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

function pointerSelectionStyle(view: EditorView, event: MouseEvent): MouseSelectionStyle | null {
  const target = pointerTextTarget(event);

  if (event.button !== 0 || !target) {
    return null;
  }

  if (target.matches(headingSelector) && event.detail !== 1) {
    return null;
  }

  let start = pointerPosition(view, event);
  let selection = view.state.selection;

  const rangeAt = (point: PointerPosition) => fieldRangeAt(view.state, point, event.detail);

  return {
    get(current, extend, multiple) {
      const from = rangeAt(start);
      const to = rangeAt(pointerPosition(view, current));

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

export const pointerSelection = EditorView.mouseSelectionStyle.of(pointerSelectionStyle);
