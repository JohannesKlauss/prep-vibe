import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import type { PfmRegion, readPfmContent } from "./pfm-content-regions";
import { fencePosition } from "./pfm-fence-position";
import { escapedTextStart } from "./pfm-inline";
import { intersects, range, readEmptyListMarker, walk, type SourceRange } from "./pfm-tree";

const nonEditableRegions = new Set(["comment", "component", "definition", "field-label", "label"]);
const delimitedLiterals = new Set(["html", "mustache", "footnote_reference", "link"]);

function plainTextPosition(cursor: Cursor) {
  const first = cursor.source.slice(cursor.start, cursor.end).search(/\S/u);

  if (first < 0) return undefined;

  // Keep the separator of a field and the backslash of an escape attached.
  return cursor.start + first + Number(escapedTextStart(cursor));
}

function startsBeforeToken(cursor: Cursor, kind: string, region: PfmRegion | undefined) {
  switch (region?.kind) {
    case "image":
      return true;
    case "link":
      return (
        region.form !== "inline" ||
        !cursor.source.slice(cursor.value_start, cursor.value_end).trim()
      );
    default:
      return delimitedLiterals.has(kind);
  }
}

function emptyListEntryEnd(cursor: Cursor) {
  const newline = cursor.source.indexOf("\n", cursor.start);
  const end = newline < 0 ? cursor.source.length : newline;
  const line = cursor.source.slice(cursor.start, end);

  // An authored separator gives typing a place after the marker, even when
  // the parser has yet to recognize an empty bullet or checkbox as such.
  if (/[ \t]$/.test(line) && readEmptyListMarker(line)) return end;
}

const textPositions = new Map<string, (cursor: Cursor) => number | undefined>([
  ["paragraph", emptyListEntryEnd],
  ["list_item", emptyListEntryEnd],
  ["text", plainTextPosition],
  ["code_fence", fencePosition],
  [
    "code_span",
    (cursor) => (cursor.value_start < cursor.value_end ? cursor.value_start : undefined),
  ],
]);

function textPosition(cursor: Cursor, kind: string, region: PfmRegion | undefined) {
  if (startsBeforeToken(cursor, kind, region)) return cursor.start;

  return textPositions.get(kind)?.(cursor);
}

function containsEditableText(kind: string, region: PfmRegion | undefined) {
  if (kind === "directive_label") return false;

  // Parsed custom containers have a Markdown body, even if displayed literally.
  if (region?.kind === "literal")
    return kind === "directive_container" || delimitedLiterals.has(kind);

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
