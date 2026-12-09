import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import type { PfmRegion, readPfmContent } from "./pfm-content-regions";
import { escapedTextStart } from "./pfm-inline";
import { intersects, range, walk, type SourceRange } from "./pfm-tree";

const nonEditableRegions = new Set([
  "comment",
  "component",
  "definition",
  "field-label",
  "image",
  "label",
  "literal",
]);

function plainTextPosition(cursor: Cursor) {
  const first = cursor.source.slice(cursor.start, cursor.end).search(/\S/u);

  if (first < 0) return undefined;

  // Keep the separator of a field and the backslash of an escape attached.
  return cursor.start + first + Number(escapedTextStart(cursor));
}

function fencePosition(cursor: Cursor) {
  const { source, value_start: from, value_end: to } = cursor;

  if (from > to || source[from - 1] !== "\n") return undefined;

  const body = source.slice(from, to);
  const contentLine = /^[^\n]*\S[^\n]*/mu.exec(body);

  // The parser's value includes quote and list continuation prefixes. Typing
  // at the end of a content line leaves those authored prefixes intact.
  if (contentLine) return from + contentLine.index + contentLine[0].length;

  const firstLineEnd = source.indexOf("\n", from);
  const blankEnd = firstLineEnd < 0 ? to : Math.min(to, firstLineEnd);

  if (kind_to_string(cursor.parent_kind) === "root") return blankEnd;

  const openingColumn = cursor.start - source.lastIndexOf("\n", cursor.start - 1) - 1;

  // A list may contain an unindented blank line that only remains in it while blank.
  return blankEnd - from >= openingColumn ? blankEnd : undefined;
}

function textPosition(cursor: Cursor, kind: string, region: PfmRegion | undefined) {
  if (region?.kind === "link" && region.form !== "inline") return cursor.start;

  switch (kind) {
    case "text":
      return plainTextPosition(cursor);
    case "code_fence":
      return fencePosition(cursor);
    case "code_span":
      return cursor.value_start < cursor.value_end ? cursor.value_start : undefined;
  }
}

function containsEditableText(kind: string, region: PfmRegion | undefined) {
  // Parsed custom containers also have a Markdown body, even if displayed literally.
  if (kind === "directive_container") return true;

  if (kind === "directive_label") return false;

  return !region || !nonEditableRegions.has(region.kind);
}

function positionWithin(point: number | undefined, span: SourceRange) {
  if (point === undefined) return undefined;

  if (point < span.fromUtf16 || point > span.toUtf16) return undefined;

  return point;
}

export function firstEditableText(parsed: ReturnType<typeof readPfmContent>, span: SourceRange) {
  if (Result.isFailure(parsed)) return undefined;

  const { tree, regions } = parsed.value;
  let position: number | undefined;

  walk(tree, (kind, cursor) => {
    if (position !== undefined || !intersects(span, range(cursor.start, cursor.end))) return false;

    const region = regions.get(cursor.index);

    if (!containsEditableText(kind, region)) return false;

    position = positionWithin(textPosition(cursor, kind, region), span);

    return position === undefined;
  });

  return position;
}
