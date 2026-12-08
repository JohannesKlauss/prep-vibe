import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import { Option } from "byenull";
import { range, type FieldRow, type ReferenceBody, type SourceRange } from "./pfm-tree";

const inlineKinds = new Set([
  "text",
  "strong_emphasis",
  "emphasis",
  "code_span",
  "link",
  "image",
  "strikethrough",
  "superscript",
  "subscript",
]);

function fieldRow(cursor: Cursor): FieldRow | undefined {
  const item = cursor.index;
  const itemEnd = cursor.end;

  if (cursor.meta()?.checked !== undefined || !cursor.goto_first_child()) {
    return undefined;
  }

  const loose = kind_to_string(cursor.kind) === "paragraph";
  const eligible = !loose || (cursor.end === itemEnd && cursor.goto_first_child());
  const row = eligible ? readRow(cursor, itemEnd) : undefined;
  cursor.move_to(item);

  return row;
}

function readRow(cursor: Cursor, end: number): FieldRow | undefined {
  const { source, value_start: labelStart, value_end: labelEnd } = cursor;
  const label = source.slice(labelStart, labelEnd);

  if (kind_to_string(cursor.kind) !== "strong_emphasis" || !/^[ \t]*\S[^\n]*:$/.test(label)) {
    return undefined;
  }

  const labelMarkup = range(cursor.start, cursor.end);
  const labelSyntaxEnd = labelMarkup.toUtf16;
  const tail = source.slice(labelSyntaxEnd, end).trimEnd();
  const match = /^[ \t]+(\S[^\n]*)$/.exec(tail);

  if (!match || !hasInlineValue(cursor)) {
    return undefined;
  }

  const valueEnd = labelSyntaxEnd + tail.length;

  const escapesColon = /(?:^|[^\\])(?:\\\\)*\\:$/.test(label);

  return {
    labelMarkup,
    label: range(labelStart, labelEnd),
    key: range(labelStart, labelEnd - (escapesColon ? 2 : 1)),
    value: range(valueEnd - match[1].length, valueEnd),
  };
}

function hasInlineValue(cursor: Cursor) {
  while (cursor.goto_next_sibling()) {
    if (!inlineKinds.has(kind_to_string(cursor.kind))) {
      return false;
    }
  }

  return true;
}

function readRows(cursor: Cursor) {
  const fields: FieldRow[] = [];

  if (cursor.meta()?.ordered !== false || !cursor.goto_first_child()) {
    return undefined;
  }

  let valid = true;

  do {
    const field = fieldRow(cursor);

    if (!field) {
      valid = false;
      break;
    }

    fields.push(field);
  } while (cursor.goto_next_sibling());

  cursor.goto_parent();

  return valid ? fields : undefined;
}

function skipBodyPreamble(cursor: Cursor) {
  while (["directive_label", "line_break"].includes(kind_to_string(cursor.kind))) {
    if (!cursor.goto_next_sibling()) {
      break;
    }
  }
}

export function readReferenceBody(cursor: Cursor, body: SourceRange): ReferenceBody {
  const fallback = cursor.source.slice(body.fromUtf16, body.toUtf16).trim()
    ? { kind: "markdown" as const }
    : { kind: "empty" as const };

  if (!cursor.goto_first_child()) {
    return fallback;
  }

  skipBodyPreamble(cursor);

  const list = range(cursor.start, cursor.end);

  const fields =
    kind_to_string(cursor.kind) === "list" && list.toUtf16 <= body.toUtf16
      ? readRows(cursor)
      : undefined;

  cursor.goto_parent();

  if (!fields) {
    return fallback;
  }

  return {
    kind: "fields",
    rows: fields,
    list,
    remainder: cursor.source.slice(list.toUtf16, body.toUtf16).trim()
      ? Option.some(range(list.toUtf16, body.toUtf16))
      : Option.none(),
  };
}
