import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { readDirectiveSpan } from "./pfm-directives";
import { readComponentSpan } from "./pfm-components";
import { readPfmDefinition, readPfmImage, readPfmLink } from "./pfm-references";
import type { PfmDefinition, PfmImage, PfmLink } from "./pfm-references";
import { literalKinds, parsePfmSyntax } from "./pfm-syntax";
import { metadataEnd } from "./note-protection";
import {
  range,
  replaceRanges,
  walk,
  type DirectiveSpan,
  type NoteContext,
  type SourceRange,
} from "./pfm-tree";

export type PfmRegion =
  | { kind: "component" | "directive"; block: DirectiveSpan; range: SourceRange }
  | { kind: "literal" | "label" | "comment"; range: SourceRange }
  | PfmLink
  | PfmImage
  | PfmDefinition;

export type PfmRegions = ReadonlyMap<number, PfmRegion>;

function authoredBlock(
  kind: "component" | "directive",
  span: SourceRange,
  block: DirectiveSpan | undefined,
): PfmRegion {
  return block ? { kind, block, range: span } : { kind: "literal", range: span };
}

function inlineRegion(cursor: Cursor, kind: string, context: NoteContext) {
  const span = range(cursor.start, cursor.end);

  switch (kind) {
    case "link":
      return readPfmLink(cursor, context) ?? { kind: "literal" as const, range: span };
    case "image":
      return readPfmImage(cursor) ?? { kind: "literal" as const, range: span };
    case "definition":
      return readPfmDefinition(cursor, context);
    case "html_comment":
      return { kind: "comment" as const, range: span };
    case "directive_label":
      return { kind: "label" as const, range: span };
  }
}

function region(cursor: Cursor, kind: string, context: NoteContext): PfmRegion | undefined {
  const span = range(cursor.start, cursor.end);

  switch (kind) {
    case "html":
      return authoredBlock("component", span, readComponentSpan(cursor, context));
    case "directive_container":
      return authoredBlock("directive", span, readDirectiveSpan(cursor, kind));
    case "directive_inline":
    case "directive_leaf":
      return { kind: "literal", range: span };
    default:
      return literalKinds.has(kind) && kind !== "html_comment"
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

function readRegions(tree: Cursor, context: NoteContext) {
  const regions = new Map<number, PfmRegion>();
  const inertDefinitions: SourceRange[] = [];

  walk(tree, (kind, cursor) => {
    const current = region(cursor, kind, context);

    if (!current) return true;

    regions.set(cursor.index, current);

    if (current.kind === "literal") recordInertDefinitions(cursor, inertDefinitions);

    return editableChildren.has(current.kind);
  });

  return { regions, inertDefinitions };
}

export function readPfmContent(source: string, context: NoteContext) {
  const end = metadataEnd(source);
  const metadata = end ? [range(0, end)] : [];
  const parsed = parsePfmSyntax(source, metadata);

  if (Result.isFailure(parsed)) return parsed;

  const initial = readRegions(parsed.value, context);

  if (!initial.inertDefinitions.length) {
    return Result.succeed({ tree: parsed.value, regions: initial.regions });
  }

  // The parser resolves definition names across the whole tree. A literal region
  // cannot contribute definitions, so disable those openers without moving spans.
  const neutral = replaceRanges(
    source,
    initial.inertDefinitions.map(({ fromUtf16 }) => ({
      span: range(fromUtf16, fromUtf16 + 1),
      replace: () => "(",
    })),
  );

  return Result.pipe(
    parsePfmSyntax(neutral ?? source, metadata),
    Result.map((tree) => ({ tree, regions: readRegions(tree, context).regions })),
  );
}

export type PfmContent = Result.InferSuccess<ReturnType<typeof readPfmContent>>;
