import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import type { PfmRegion, readPfmContent } from "./pfm-content-regions";
import { fencePosition } from "./pfm-fence-position";
import { escapedTextStart } from "./pfm-inline";
import { intersects, range, walk, type SourceRange } from "./pfm-tree";

const nonEditableRegions = new Set(["comment", "component", "definition", "field-label", "label"]);
const delimitedLiterals = new Set(["html", "mustache", "footnote_reference"]);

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
      return region.form !== "inline" || cursor.value_start === cursor.value_end;
    default:
      return delimitedLiterals.has(kind);
  }
}

function textPosition(cursor: Cursor, kind: string, region: PfmRegion | undefined) {
  if (startsBeforeToken(cursor, kind, region)) return cursor.start;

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
