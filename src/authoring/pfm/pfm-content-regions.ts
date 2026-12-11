import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { readDirectiveSpan } from "./pfm-directives";
import { readComponentSpan, type ComponentSpan } from "./pfm-components";
import { readPfmDefinition, readPfmImage, readPfmLink } from "./pfm-references";
import type { PfmDefinition, PfmImage, PfmLink } from "./pfm-references";
import { literalKinds, parsePfmSyntax } from "./pfm-syntax";
import { metadataEnd } from "./note-protection";
import {
  range,
  replaceRanges,
  walk,
  type DirectiveSpan,
  type FieldRow,
  type PfmReferenceContext,
  type SourceRange,
} from "./pfm-tree";

export type PfmRegion =
  | { kind: "component"; block: ComponentSpan; range: SourceRange }
  | { kind: "directive"; block: DirectiveSpan; range: SourceRange }
  | { kind: "literal" | "label" | "comment"; range: SourceRange }
  | { kind: "field-label"; range: SourceRange; content: SourceRange }
  | PfmLink
  | PfmImage
  | PfmDefinition;

export type PfmRegions = ReadonlyMap<number, PfmRegion>;

function authoredBlock(
  kind: "component" | "directive",
  span: SourceRange,
  block: ComponentSpan | undefined,
): PfmRegion {
  return block ? { kind, block, range: span } : { kind: "literal", range: span };
}

function inlineRegion(cursor: Cursor, kind: string, context: PfmReferenceContext) {
  const span = range(cursor.start, cursor.end);

  switch (kind) {
    case "link":
      return readPfmLink(cursor, context) ?? { kind: "literal" as const, range: span };
    case "image":
      return readPfmImage(cursor) ?? { kind: "literal" as const, range: span };
    case "definition":
      return readPfmDefinition(cursor, context);
    case "directive_label":
      return { kind: "label" as const, range: span };
  }
}

function region(
  cursor: Cursor,
  kind: string,
  context: PfmReferenceContext,
  source: string,
): PfmRegion | undefined {
  const span = range(cursor.start, cursor.end);

  switch (kind) {
    case "html_comment":
      return { kind: "comment", range: span };
    case "html":
    case "directive_leaf":
      return authoredBlock("component", span, readComponentSpan(cursor, kind, context));
    case "directive_container":
      return authoredBlock("directive", span, readDirectiveSpan(cursor, kind, source));
    case "directive_inline":
      return { kind: "literal", range: span };
    default:
      return literalKinds.has(kind)
        ? { kind: "literal", range: span }
        : inlineRegion(cursor, kind, context);
  }
}

const editableChildren = new Set(["directive", "link"]);

function recordInertDefinitions(cursor: Cursor, definitions: SourceRange[]) {
  walk(cursor, (kind, descendant) => {
    if (kind === "definition") definitions.push(range(descendant.start, descendant.end));

    return true;
  });
}

function recordFieldLabels(current: PfmRegion, labels: Map<number, FieldRow>) {
  if (current.kind !== "directive") return;

  const { value } = current.block;

  if (!("reference" in value) || value.reference.kind !== "fields") return;

  for (const row of value.reference.rows) labels.set(row.labelMarkup.fromUtf16, row);
}

function fieldLabel(cursor: Cursor, labels: ReadonlyMap<number, FieldRow>): PfmRegion | undefined {
  const row = labels.get(cursor.start);

  if (row?.labelMarkup.toUtf16 === cursor.end) {
    return { kind: "field-label", range: row.labelMarkup, content: row.label };
  }
}

function readRegions(tree: Cursor, context: PfmReferenceContext, source: string) {
  const regions = new Map<number, PfmRegion>();
  const inertDefinitions: SourceRange[] = [];
  const labels = new Map<number, FieldRow>();

  walk(tree, (kind, cursor) => {
    const current = fieldLabel(cursor, labels) ?? region(cursor, kind, context, source);

    if (!current) return true;

    regions.set(cursor.index, current);
    recordFieldLabels(current, labels);

    if (current.kind === "literal") recordInertDefinitions(cursor, inertDefinitions);

    if (current.kind === "directive" && current.block.value.kind === "random-table") {
      recordInertDefinitions(cursor, inertDefinitions);

      return false;
    }

    return editableChildren.has(current.kind);
  });

  return { regions, inertDefinitions };
}

function neutralizeDefinitions(source: string, definitions: readonly SourceRange[]) {
  // The parser resolves definition names across the whole tree. A literal region
  // cannot contribute definitions, so disable those openers without moving spans.
  return (
    replaceRanges(
      source,
      definitions.map(({ fromUtf16 }) => ({
        span: range(fromUtf16, fromUtf16 + 1),
        replace: () => "(",
      })),
    ) ?? source
  );
}

export function readPfmContent(source: string, context: PfmReferenceContext) {
  const metadata = [range(0, metadataEnd(source))];
  const parsed = parsePfmSyntax(source, metadata);

  if (Result.isFailure(parsed)) return parsed;

  const initial = readRegions(parsed.value, context, source);

  if (!initial.inertDefinitions.length) {
    return Result.succeed({ tree: parsed.value, regions: initial.regions });
  }

  return Result.pipe(
    parsePfmSyntax(neutralizeDefinitions(source, initial.inertDefinitions), metadata),
    Result.map((tree) => ({ tree, regions: readRegions(tree, context, source).regions })),
  );
}

export type PfmContent = Result.InferSuccess<ReturnType<typeof readPfmContent>>;
