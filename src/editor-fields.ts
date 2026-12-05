import { EditorSelection, type EditorState, type SelectionRange } from "@codemirror/state";
import { EditorView, type MouseSelectionStyle } from "@codemirror/view";
import { Option } from "byenull";
import type { EditorChange } from "./editor-commands";
import {
  editableFieldRows,
  projectEditorChanges,
  readPfmProjection,
  touchesHiddenText,
} from "./editor-projection";
import type { FieldRow, PfmProjection } from "./pfm";

type DirectiveSpan = PfmProjection["directives"][number];

const fieldName = "Field";
const fieldMarkdown = `*${fieldName}:* Value`;
const listPrefix = /^(?:[ \t]*>[ \t]*)*[ \t]*[-+*][ \t]+/;

function fieldInsertion(state: EditorState, opening: number, after?: FieldRow) {
  const openingLine = state.doc.lineAt(opening);

  if (!after) {
    const prefix = state.sliceDoc(openingLine.from, opening) + "- ";

    return { from: openingLine.to + 1, prefix, suffix: "\n" };
  }

  const line = state.doc.lineAt(after.label.fromUtf16);
  const marker = listPrefix.exec(line.text)?.[0];

  return marker ? { from: line.to, prefix: "\n" + marker, suffix: "" } : undefined;
}

function projectsInsertedField(
  state: EditorState,
  changes: EditorChange["changes"],
  opening: number,
  anchor: number,
) {
  const value = projectEditorChanges(state, changes).directives.find(
    (candidate) => candidate.opening.fromUtf16 === opening,
  )?.value;

  const fields = value && "fields" in value ? value.fields : Option.none();

  return Option.isSome(fields) && fields.value.some((row) => row.label.fromUtf16 === anchor);
}

function insertField(
  state: EditorState,
  directive: DirectiveSpan,
  after?: FieldRow,
): EditorChange | undefined {
  const opening = directive.opening.fromUtf16;
  const insertion = fieldInsertion(state, opening, after);

  if (!insertion) {
    return undefined;
  }

  const { from, prefix, suffix } = insertion;
  const changes = state.changes({ from, insert: prefix + fieldMarkdown + suffix });
  const anchor = from + prefix.length + 1;

  if (touchesHiddenText(state, changes)) {
    return undefined;
  }

  return projectsInsertedField(state, changes, opening, anchor)
    ? { changes, selection: { anchor, head: anchor + fieldName.length } }
    : undefined;
}

function fieldAtCaret(state: EditorState, rows: readonly FieldRow[], projection: PfmProjection) {
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);

  return rows.find(({ value }) => {
    if (line.from > value.fromUtf16 || line.to < value.toUtf16) {
      return false;
    }

    if (value.toUtf16 <= head) {
      return true;
    }

    return projection.inline.some(
      (inline) => inline.content.toUtf16 === head && inline.range.toUtf16 === value.toUtf16,
    );
  });
}

function fieldDirective(projection: PfmProjection, head: number, openingFrom?: number) {
  if (openingFrom !== undefined) {
    return projection.directives.find(({ opening }) => opening.fromUtf16 === openingFrom);
  }

  return projection.directives.findLast(
    ({ body }) => Option.isSome(body) && body.value.fromUtf16 <= head && head < body.value.toUtf16,
  );
}

export function planAddField(state: EditorState, openingFrom?: number): EditorChange | undefined {
  const { empty, head } = state.selection.main;
  const projection = readPfmProjection(state);
  const directive = fieldDirective(projection, head, openingFrom);

  if (!directive) {
    return undefined;
  }

  const rows = editableFieldRows(state, directive.value);

  if (!rows) {
    return undefined;
  }

  if (openingFrom !== undefined) {
    return insertField(state, directive, rows.at(-1));
  }

  const row = empty ? fieldAtCaret(state, rows, projection) : undefined;

  return row ? insertField(state, directive, row) : undefined;
}

export function selectedFieldValue(state: EditorState) {
  const { from, to } = state.selection.main;

  for (const { value } of readPfmProjection(state).directives) {
    const row = editableFieldRows(state, value)?.find(
      ({ label }) => label.fromUtf16 <= from && to <= label.toUtf16,
    );

    if (row) {
      return row.value;
    }
  }
}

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

function wholeFieldPart(state: EditorState, pos: number) {
  const directive = fieldDirective(readPfmProjection(state), pos);
  const rows = directive && editableFieldRows(state, directive.value);
  const row = rows?.find(({ label, value }) => label.fromUtf16 <= pos && pos <= value.toUtf16);

  if (!row) {
    return undefined;
  }

  const { label, value } = row;

  return pos <= label.toUtf16
    ? EditorSelection.undirectionalRange(label.fromUtf16, label.toUtf16 - 1)
    : EditorSelection.undirectionalRange(value.fromUtf16, value.toUtf16);
}

function draggedFieldRange(from: SelectionRange, to: SelectionRange) {
  if (from.eq(to)) {
    return to;
  }

  return to.from < from.from
    ? EditorSelection.range(from.to, to.from)
    : EditorSelection.range(from.from, to.to);
}

function fieldClickRange(view: EditorView, event: MouseEvent): MouseSelectionStyle | null {
  if (event.button !== 0 || !fieldTextTarget(event)) {
    return null;
  }

  let start = fieldPointerPosition(view, event);
  let selection = view.state.selection;

  function rangeAt({ pos, assoc }: PointerPosition) {
    const cursor = EditorSelection.cursor(pos, assoc);

    if (event.detail >= 3) {
      return wholeFieldPart(view.state, pos) ?? cursor;
    }

    return event.detail === 2 ? (view.state.wordAt(pos) ?? cursor) : cursor;
  }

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

export const fieldPointerSelection = EditorView.mouseSelectionStyle.of(fieldClickRange);
