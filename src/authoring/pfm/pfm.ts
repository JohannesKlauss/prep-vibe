import { Result } from "@praha/byethrow";
import type { NotePath } from "../../workspace/campaign-workspace";
import { planUnlink, type PfmUnlinkPlan, type UnlinkReopen } from "./pfm-unlink-label";
import { pfmReferencesTo } from "./pfm-references";
import type { PfmSourceError } from "./pfm-syntax";
import { readPfmContent, type PfmContent, type PfmRegion } from "./pfm-content-regions";
import { Cursor } from "@mdsvex/parse/cursor";
import { collectBlockTargets } from "../blocks/pfm-blocks";
import { blockPreview } from "../embeds/pfm-embed-preview";
import { escapedTextStart, visibleInline } from "./pfm-inline";
import { protectPfm } from "./pfm-protection";
import { pfmPassages, type PfmPassage } from "./pfm-text";
import { firstEditableText } from "./pfm-editable-text";
import { prepareReading } from "./pfm-reading";
import {
  collectDraftOrderedMarker,
  intersects,
  range,
  walk,
  type InlineSpan,
  type NoteContext,
  type PfmProjection,
  type SourceRange,
  type TaskMarker,
} from "./pfm-tree";

export { blockAnchor, readBlockTargets, resolveBlockAnchor } from "../blocks/pfm-blocks";

export type { BlockAnchor, BlockTarget } from "../blocks/pfm-blocks";

export { serializeBuiltInBlock } from "../blocks/pfm-block-catalog";

export type { BuiltInBlockKind, PlainBlockKind, RichBlockKind } from "../blocks/pfm-block-catalog";

export { readAuthoredDirective } from "./pfm-directives";

export { resolveNoteLink, type NoteLink } from "../note-links/note-destination";

export type {
  AuthoredDirective,
  Directive,
  FieldRow,
  ListItem,
  NoteContext,
  PfmProjection,
  SourceRange,
  TaskMarker,
} from "./pfm-tree";

const verbatimKinds = new Set(["code_fence", "definition", "table", "thematic_break"]);

function listMarker(cursor: Cursor) {
  const { start, end, source } = cursor;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;

  if (!/^[ \t]*$/.test(source.slice(lineStart, start))) {
    return undefined;
  }

  return /^([ \t]*)((?:[-+*]|\d+[.)])[ \t]+)/.exec(source.slice(start, end));
}

function visibleRanges<T>(
  items: readonly T[],
  literal: readonly SourceRange[],
  rangeOf: (item: T) => SourceRange,
) {
  return items.filter((item) => !literal.some((span) => intersects(span, rangeOf(item))));
}

function nodeRange(cursor: Cursor) {
  return range(cursor.start, cursor.end);
}

type CollectedProjection = {
  inline: PfmProjection["inline"][number][];
  blocks: PfmProjection["blocks"][number][];
  draftOrderedMarkers: SourceRange[];
  directives: PfmProjection["directives"][number][];
  blockPreviews: PfmProjection["blockPreviews"][number][];
  literal: SourceRange[];
  definitions: SourceRange[];
  verbatim: SourceRange[];
  escapes: SourceRange[];
};

function emptyProjection(): CollectedProjection {
  return {
    inline: [],
    blocks: [],
    draftOrderedMarkers: [],
    directives: [],
    blockPreviews: [],
    literal: [],
    definitions: [],
    verbatim: [],
    escapes: [],
  };
}

function taskMarker(cursor: Cursor, start: number): TaskMarker | undefined {
  const checked = cursor.meta()?.checked;

  if (checked !== true && checked !== false) {
    return undefined;
  }

  const marker = /^\[(?:[ xX])\](?=[ \t\n]|$)/.exec(cursor.source.slice(start, cursor.end));

  if (marker) {
    return { range: range(start, start + marker[0].length), checked };
  }
}

function visitBlock(
  blocks: CollectedProjection["blocks"],
  cursor: Cursor,
  kind: string,
  listFrom?: number,
  parentFrom: number | null = null,
) {
  if (kind === "heading") {
    // The parser can trim an empty heading's content end back into its opening markup.
    const content = range(cursor.value_start, Math.max(cursor.value_start, cursor.value_end));
    blocks.push({ kind: "heading", range: nodeRange(cursor), content, level: cursor.extra });
  }

  if (kind !== "list_item" || listFrom === undefined) {
    return;
  }

  const mark = listMarker(cursor);

  if (mark) {
    blocks.push({
      kind: "list-item",
      range: nodeRange(cursor),
      marker: range(cursor.start + mark[1].length, cursor.start + mark[0].length),
      ordered: /^\d/.test(mark[2]),
      listFrom,
      parentFrom,
      task: taskMarker(cursor, cursor.start + mark[0].length),
    });
  }
}

function collectUnstyledRange(projection: CollectedProjection, cursor: Cursor, kind: string) {
  if (kind === "text" && escapedTextStart(cursor)) {
    projection.escapes.push(range(cursor.start - 1, cursor.start));
  }

  if (kind === "definition") {
    projection.definitions.push(nodeRange(cursor));
  }

  if (verbatimKinds.has(kind)) {
    projection.verbatim.push(nodeRange(cursor));
  }
}

function projectRegion(
  projection: CollectedProjection,
  region: PfmRegion | undefined,
  context: NoteContext,
) {
  switch (region?.kind) {
    case "literal":
      projection.literal.push(region.range);

      return false;
    case "component":
    case "directive":
      projection.directives.push(region.block);
      projection.blockPreviews.push(blockPreview(region.block, context));

      return region.kind === "directive" && region.block.value.kind !== "random-table";
    case "image":
    case "comment":
      return false;
    default:
      return true;
  }
}

function collectProjection({ tree, regions }: PfmContent, source: string, context: NoteContext) {
  const projection = emptyProjection();
  const listParents = new Map<number, number | null>();

  walk(tree, (kind, cursor, parent) => {
    const region = regions.get(cursor.index);

    if (!projectRegion(projection, region, context)) return false;

    collectUnstyledRange(projection, cursor, kind);
    collectDraftOrderedMarker(
      projection.draftOrderedMarkers,
      source,
      { kind, start: cursor.start },
      parent,
    );

    if (kind === "list") {
      listParents.set(cursor.start, parent.kind === "list_item" ? parent.start : null);
    }

    const listFrom = parent.kind === "list" ? parent.start : undefined;
    visitBlock(projection.blocks, cursor, kind, listFrom, listParents.get(parent.start) ?? null);

    const span = visibleInline(cursor, kind, parent.end, region);

    if (span) projection.inline.push(span);

    return region?.kind !== "field-label";
  });

  return projection;
}

function inlineConflicts(span: InlineSpan, hidden: SourceRange) {
  const withinLabel =
    span.content.fromUtf16 <= hidden.fromUtf16 && hidden.toUtf16 <= span.content.toUtf16;

  return !(span.kind === "link" && withinLabel) && intersects(span.range, hidden);
}

function projectionFromSyntax(syntax: PfmContent, markdownLf: string, context: NoteContext) {
  const projection = collectProjection(syntax, markdownLf, context);
  const passages = collectBlockTargets(syntax.tree, markdownLf, projection.directives);
  const markers = passages.protectedMarkers.map(({ range }) => range);

  const comments = [...syntax.regions.values()].flatMap((region) =>
    region.kind === "comment" ? [region.range] : [],
  );

  const protection = protectPfm(markdownLf, comments, markers);
  const hidden = [...projection.literal, ...protection.ranges];

  // A separator must be present in the authored source. Masked comments also produce spaces.
  const blocks = projection.blocks.filter(
    (block) =>
      block.kind === "list-item" ||
      /[ \t]/.test(markdownLf.charAt(block.range.fromUtf16 + block.level)),
  );

  const projected: PfmProjection = {
    ...projection,
    passages,
    blocks,
    inline: projection.inline.filter(
      (span) => !hidden.some((range) => inlineConflicts(span, range)),
    ),
    escapes: visibleRanges(projection.escapes, projection.literal, (span) => span),
    protected: protection.ranges,
    failed: false,
  };

  return { projection: projected, protection };
}

function leadingHeading(source: string, projection: PfmProjection) {
  const heading = projection.blocks.find((block) => block.kind === "heading");

  if (!heading) {
    return undefined;
  }

  const start = heading.range.fromUtf16;

  const hidden = [...projection.protected, ...projection.definitions].sort(
    (a, b) => a.fromUtf16 - b.fromUtf16,
  );

  const visibleStart = hidden.reduce(
    (offset, { fromUtf16, toUtf16 }) =>
      fromUtf16 < start && !source.slice(offset, fromUtf16).trim() ? toUtf16 : offset,
    0,
  );

  return source.slice(visibleStart, start).trim() ? undefined : heading;
}

function failedProjection(markdownLf: string) {
  const protection = protectPfm(markdownLf, [], []);

  const projection: PfmProjection = {
    ...emptyProjection(),
    passages: { targets: [], markers: [], protectedMarkers: [], anchorsByNode: new Map() },
    protected: protection.ranges,
    failed: true,
  };

  return { projection, protection };
}

function copyContentCursor({ tree, regions }: PfmContent): PfmContent {
  return { tree: new Cursor(tree.buffer, tree.source), regions };
}

export function projectPfm(markdownLf: string, context: NoteContext) {
  const syntax = readPfmContent(markdownLf, context);

  const { projection, protection } = Result.isSuccess(syntax)
    ? projectionFromSyntax(syntax.value, markdownLf, context)
    : failedProjection(markdownLf);

  const readProjection = () => prepareReading(markdownLf, syntax, projection, context);

  const title =
    context.title ?? context.campaign.notes.find((note) => note.path === context.path)?.title;

  let passages: readonly PfmPassage[] | undefined;

  function readPassages() {
    if (passages) return passages;

    if (Result.isSuccess(syntax)) {
      passages = pfmPassages(markdownLf, syntax.value, title);

      return passages;
    }

    const { content } = readProjection();
    passages =
      content.kind === "literal"
        ? [...content.text.matchAll(/[^\n]+/g)].flatMap((match) => {
            const [line] = match;
            const index = match.index;
            const text = line.trim();

            return text ? [{ text, range: range(index, index + line.length) }] : [];
          })
        : [];

    return passages;
  }

  const unlinkSource = { source: markdownLf, context, protectedRanges: protection.ranges };

  return {
    markdownLf,
    context,
    protection,
    projection,
    titleHeading: leadingHeading(markdownLf, projection),
    read: () => readProjection().content,
    readProjection,
    readContent: () => Result.pipe(syntax, Result.map(copyContentCursor)),
    readPassages,
    editableTextStart: (span: SourceRange) => firstEditableText(syntax, span),
    readBindings: () =>
      Result.pipe(
        syntax,
        Result.map(({ regions }) =>
          [...regions.values()].filter(
            (region) => region.kind === "link" || region.kind === "image",
          ),
        ),
      ),
    referencesTo: (target: NotePath) =>
      Result.pipe(
        syntax,
        Result.map(({ regions }) => {
          const { links, definitions, embeds } = pfmReferencesTo(regions, context, target);

          return { links, definitions, embeds: embeds.map(({ span }) => span.range) };
        }),
      ),
    planUnlinkTo: (
      target: NotePath,
      reopen?: UnlinkReopen,
    ): Result.Result<PfmUnlinkPlan, PfmSourceError | "unsafe-reference"> =>
      Result.pipe(
        syntax,
        Result.andThen((content) => planUnlink({ ...unlinkSource, content, target, reopen })),
      ),
  } as const;
}

export type PfmDocument = ReturnType<typeof projectPfm>;

export function projectPfmInContext(document: PfmDocument, context: NoteContext) {
  const previous = document.context;

  return previous.campaign === context.campaign &&
    previous.path === context.path &&
    previous.title === context.title
    ? document
    : projectPfm(document.markdownLf, context);
}
