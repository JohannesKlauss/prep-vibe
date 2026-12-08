import type { EditorState } from "@codemirror/state";
import { Option } from "byenull";
import type { EditorChange } from "./editor-commands";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-pfm-state";
import type { FieldRow, PfmProjection } from "../../authoring/pfm/pfm";
import { fieldValueEndsAt, structuredFields } from "../../authoring/pfm/pfm-field-positions";

type DirectiveSpan = PfmProjection["directives"][number];

const fieldName = "Field";
const fieldMarkdown = `*${fieldName}:* Value`;

function fieldInsertion(state: EditorState, opening: number, after?: FieldRow) {
  const openingLine = state.doc.lineAt(opening);

  if (!after) {
    const prefix = state.sliceDoc(openingLine.from, opening) + "- ";

    return { from: openingLine.to + 1, prefix, suffix: "\n" };
  }

  const line = state.doc.lineAt(after.label.fromUtf16);
  const prefix = state.sliceDoc(line.from, after.labelMarkup.fromUtf16);

  return { from: line.to, prefix: "\n" + prefix, suffix: "" };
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

  return value && structuredFields(value)?.rows.some((row) => row.label.fromUtf16 === anchor);
}

function insertField(
  state: EditorState,
  directive: DirectiveSpan,
  after?: FieldRow,
): EditorChange | undefined {
  const opening = directive.opening.fromUtf16;
  const insertion = fieldInsertion(state, opening, after);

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
  const { empty, head } = state.selection.main;

  if (!empty) {
    return undefined;
  }

  const { from } = state.doc.lineAt(head);
  const row = rows.find(({ value }) => state.doc.lineAt(value.fromUtf16).from === from);

  if (row && fieldValueEndsAt(projection, row, head)) {
    return row;
  }
}

function fieldDirective(projection: PfmProjection, head: number) {
  return projection.directives.findLast(
    ({ body }) => Option.isSome(body) && body.value.fromUtf16 <= head && head < body.value.toUtf16,
  );
}

export function planAddField(state: EditorState, openingFrom?: number): EditorChange | undefined {
  const { head } = state.selection.main;
  const projection = readPfmProjection(state);

  const directive =
    openingFrom === undefined
      ? fieldDirective(projection, head)
      : projection.directives.find(({ opening }) => opening.fromUtf16 === openingFrom);

  if (!directive || !("reference" in directive.value)) {
    return undefined;
  }

  const { reference } = directive.value;

  if (reference.kind === "markdown") {
    return undefined;
  }

  const rows = structuredFields(directive.value)?.rows ?? [];

  if (openingFrom !== undefined) {
    return insertField(state, directive, rows.at(-1));
  }

  const row = fieldAtCaret(state, rows, projection);

  return row ? insertField(state, directive, row) : undefined;
}
