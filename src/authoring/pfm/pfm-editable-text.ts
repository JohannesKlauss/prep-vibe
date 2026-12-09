import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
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

function textPosition(cursor: Cursor, kind: string) {
  if (kind === "text") {
    // Keep an escaped punctuation character attached to its backslash.
    return escapedTextStart(cursor) ? cursor.start + 1 : cursor.start;
  }

  if (kind === "code_fence" || kind === "code_span") {
    if (cursor.value_start < cursor.value_end) return cursor.value_start;
  }
}

function containsEditableText(kind: string, region: PfmRegion | undefined) {
  // Parsed custom containers also have a Markdown body, even if displayed literally.
  if (kind === "directive_container") return true;

  if (kind === "directive_label") return false;

  return !region || !nonEditableRegions.has(region.kind);
}

function textPositionWithin(cursor: Cursor, kind: string, span: SourceRange) {
  const point = textPosition(cursor, kind);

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

    if (!containsEditableText(kind, regions.get(cursor.index))) return false;

    position = textPositionWithin(cursor, kind, span);

    return position === undefined;
  });

  return position;
}
