import type { NoteLink } from "../note-links/note-destination";
import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import type { Option } from "byenull";
import type { BlockIndex } from "../blocks/pfm-blocks";
import type { Campaign, NotePath } from "../../workspace/campaign-workspace";
import type { EmbedReference } from "../embeds/embed-reference";
import type { RandomTable } from "../random-tables/random-table";

export type SourceRange = { readonly fromUtf16: number; readonly toUtf16: number };

export type NoteContext = { campaign: Campaign; path: NotePath; title?: string };

export type PfmReferenceContext = { campaign: Pick<Campaign, "notes">; path: NotePath };

export type InlineSpan =
  | { kind: "strong" | "emphasis" | "code"; range: SourceRange; content: SourceRange }
  | { kind: "link"; range: SourceRange; content: SourceRange; target: NoteLink };

export type TaskMarker = { range: SourceRange; checked: boolean };

export type ListItem = {
  kind: "list-item";
  range: SourceRange;
  marker: SourceRange;
  ordered: boolean;
  listFrom: number;
  parentFrom: number | null;
  task?: TaskMarker;
};

export const searchableReadingBlocks = [
  "heading",
  "paragraph",
  "list_item",
  "table_header",
  "table_row",
] as const;

export type BlockSpan =
  | { kind: "heading"; range: SourceRange; content: SourceRange; level: number }
  | ListItem;

export type FieldRow = {
  labelMarkup: SourceRange;
  label: SourceRange;
  key: SourceRange;
  value: SourceRange;
};

export type StructuredFields = {
  kind: "fields";
  list: SourceRange;
  rows: readonly FieldRow[];
  remainder: Option.Option<SourceRange>;
};

export type ReferenceBody = StructuredFields | { kind: "empty" } | { kind: "markdown" };

export type ReferenceBlock = {
  kind: "stat-sheet" | "info-box";
  label: string;
  body: SourceRange;
  reference: ReferenceBody;
};

export type AuthoredDirective =
  | { kind: "read-aloud"; label: string; body: SourceRange }
  | ReferenceBlock;

export type RandomTableDirective = { kind: "random-table"; label: string } & (
  | { state: "starter" }
  | { state: "complete"; table: RandomTable; layout: SourceRange }
);

export type Directive =
  | AuthoredDirective
  | RandomTableDirective
  | { kind: "note-embed"; label: string; embed: EmbedReference }
  | { kind: "npc-stat-block"; label: string; note: NoteLink; destination: string }
  | { kind: "callout"; label: string; tone: "info" | "warning" }
  | { kind: "timeline"; label: string };

export type DirectiveSpan = {
  value: Directive;
  range: SourceRange;
  opening: SourceRange;
  title: SourceRange;
  body: Option.Option<SourceRange>;
  closing: Option.Option<SourceRange>;
};

export type BlockPreview =
  | Pick<DirectiveSpan, "range" | "title">
  | { range: SourceRange; label: string };

export type PfmProjection = Readonly<{
  passages: BlockIndex;
  inline: readonly InlineSpan[];
  blocks: readonly BlockSpan[];
  draftOrderedMarkers: readonly SourceRange[];
  directives: readonly DirectiveSpan[];
  blockPreviews: readonly BlockPreview[];
  protected: readonly SourceRange[];
  literal: readonly SourceRange[];
  definitions: readonly SourceRange[];
  verbatim: readonly SourceRange[];
  escapes: readonly SourceRange[];
  failed: boolean;
}>;

export function range(fromUtf16: number, toUtf16: number): SourceRange {
  return { fromUtf16, toUtf16 };
}

export function readEmptyListMarker(line: string) {
  return /^([ \t]*)((?:[-+*]|\d+[.)])[ \t]+)(?:\[[ xX]\][ \t]*)?$/.exec(line);
}

export function collectDraftOrderedMarker(
  markers: SourceRange[],
  source: string,
  { kind, start }: { kind: string; start: number },
  parent: PfmParent,
) {
  if (kind !== "text" || !/^\d/.test(source.charAt(start))) return;

  if (parent.kind !== "paragraph" && parent.kind !== "list_item") return;

  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const nextLine = source.indexOf("\n", start);
  const lineEnd = nextLine < 0 ? source.length : nextLine;
  const marker = readEmptyListMarker(source.slice(lineStart, lineEnd));

  if (marker?.[2] === source.slice(start, lineEnd)) {
    markers.push(range(start, lineEnd));
  }
}

export function intersects(first: SourceRange, second: SourceRange) {
  return first.fromUtf16 < second.toUtf16 && second.fromUtf16 < first.toUtf16;
}

export function visibleInlineStart(projection: PfmProjection, source: SourceRange) {
  const start = projection.inline.reduce(
    (start, { range, content }) =>
      range.fromUtf16 === start && range.toUtf16 <= source.toUtf16 ? content.fromUtf16 : start,
    source.fromUtf16,
  );

  const escape = projection.escapes.find(({ fromUtf16 }) => fromUtf16 === start);

  return escape?.toUtf16 ?? start;
}

export function visibleInlineEnd(projection: PfmProjection, source: SourceRange) {
  return projection.inline.reduce(
    (end, { range, content }) =>
      range.toUtf16 === end && source.fromUtf16 <= range.fromUtf16 ? content.toUtf16 : end,
    source.toUtf16,
  );
}

type SourceReplacement = { span: SourceRange; replace: (value: string) => string };

export function replaceRanges(source: string, replacements: readonly SourceReplacement[]) {
  let result = "";
  let offset = 0;

  for (const { span, replace } of replacements) {
    const { fromUtf16: from, toUtf16: to } = span;

    if (from < offset || to > source.length) {
      return undefined;
    }

    if (from > to) {
      return undefined;
    }

    result += source.slice(offset, from) + replace(source.slice(from, to));
    offset = to;
  }

  return result + source.slice(offset);
}

type PfmParent = { kind: string; start: number; end: number; tightList: boolean };

export function walk(
  cursor: Cursor,
  visit: (kind: string, cursor: Cursor, parent: PfmParent) => boolean,
  containingListIsTight = false,
) {
  const kind = kind_to_string(cursor.kind);
  const tightList = kind === "list" ? cursor.meta()?.tight === true : containingListIsTight;
  const parent = { kind, tightList, start: cursor.start, end: cursor.end };

  if (!cursor.goto_first_child()) {
    return;
  }

  do {
    if (visit(kind_to_string(cursor.kind), cursor, parent)) {
      walk(cursor, visit, tightList);
    }
  } while (cursor.goto_next_sibling());

  cursor.goto_parent();
}
