import { Result } from "@praha/byethrow";
import { literalKinds, parsePfmSyntax, PfmSourceError } from "./pfm-syntax";
import type { Cursor } from "@mdsvex/parse/cursor";
import { collectBlockTargets } from "../blocks/pfm-blocks";
import { directiveKinds, readDirectiveSpan } from "./pfm-directives";
import { blockPreview } from "../embeds/pfm-embed-preview";
import { escapedTextStart, visibleInline } from "./pfm-inline";
import { protectPfm } from "./pfm-protection";
import { prepareReading } from "./pfm-reading";
import {
  intersects,
  range,
  walk,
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

export { rawHtmlRanges } from "./pfm-tree";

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
    directives: [],
    blockPreviews: [],
    literal: [],
    definitions: [],
    verbatim: [],
    escapes: [],
  };
}

function visitDirective(
  projection: CollectedProjection,
  cursor: Cursor,
  kind: string,
  context: NoteContext,
) {
  const directive = readDirectiveSpan(cursor, kind, context);

  if (directive) {
    projection.directives.push(directive);
    projection.blockPreviews.push(blockPreview(directive, context));

    return;
  }

  const newline = cursor.source.indexOf("\n", cursor.start);
  const end = newline < 0 ? cursor.end : Math.min(newline, cursor.end);
  projection.literal.push(range(cursor.start, end));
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

function collectProjection(tree: Cursor, context: NoteContext) {
  const projection = emptyProjection();
  const listParents = new Map<number, number | null>();

  walk(tree, (kind, cursor, parent) => {
    if (literalKinds.has(kind)) {
      projection.literal.push(nodeRange(cursor));

      return false;
    }

    if (directiveKinds.has(kind)) {
      visitDirective(projection, cursor, kind, context);

      return true;
    }

    collectUnstyledRange(projection, cursor, kind);

    if (kind === "list") {
      listParents.set(cursor.start, parent.kind === "list_item" ? parent.start : null);
    }

    const listFrom = parent.kind === "list" ? parent.start : undefined;
    visitBlock(projection.blocks, cursor, kind, listFrom, listParents.get(parent.start) ?? null);
    const span = visibleInline(cursor, kind, context, parent.end);

    if (span) {
      projection.inline.push(span);
    }

    return true;
  });

  return projection;
}

function projectionFromSyntax(
  tree: Cursor,
  markdownLf: string,
  context: NoteContext,
  protectedRanges: readonly SourceRange[],
): PfmProjection {
  const projection = collectProjection(tree, context);
  const passages = collectBlockTargets(tree, markdownLf, projection.directives);
  const markers = passages.markers.map(({ range }) => range);

  const protectedWithAnchors = markers.length
    ? [...protectedRanges, ...markers].sort((a, b) => a.fromUtf16 - b.fromUtf16)
    : protectedRanges;

  const markerStarts = new Set(markers.map(({ fromUtf16 }) => fromUtf16));

  const literal = projection.literal.filter(({ fromUtf16, toUtf16 }) => {
    const start = markdownLf.lastIndexOf("\n", fromUtf16 - 1) + 1;

    return (
      !markerStarts.has(start) ||
      !/^<!-- prep-vibe:block /i.test(markdownLf.slice(fromUtf16, toUtf16))
    );
  });

  const hidden = [...literal, ...protectedWithAnchors];

  // A separator must be present in the authored source. Masked comments also produce spaces.
  const blocks = projection.blocks.filter(
    (block) =>
      block.kind === "list-item" ||
      /[ \t]/.test(markdownLf.charAt(block.range.fromUtf16 + block.level)),
  );

  return {
    ...projection,
    passages,
    blocks,
    literal,
    inline: visibleRanges(projection.inline, hidden, (span) => span.range),
    escapes: visibleRanges(projection.escapes, projection.literal, (span) => span),
    protected: protectedWithAnchors,
    failed: false,
  };
}

function analyzeProjection(
  markdownLf: string,
  context: NoteContext,
  protectedRanges: readonly SourceRange[],
): PfmProjection {
  const projection = Result.pipe(
    parsePfmSyntax(markdownLf, protectedRanges),
    Result.andThen((tree) =>
      Result.try({
        try: () => projectionFromSyntax(tree, markdownLf, context, protectedRanges),
        catch: (cause) => new PfmSourceError({ reason: "unreadable-source", cause }),
      }),
    ),
  );

  if (Result.isSuccess(projection)) return projection.value;

  return {
    ...emptyProjection(),
    passages: { targets: [], markers: [] },
    protected: protectedRanges,
    failed: true,
  };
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

export function projectPfm(markdownLf: string, context: NoteContext) {
  const base = protectPfm(markdownLf);
  const projection = analyzeProjection(markdownLf, context, base.ranges);
  const anchorRanges = projection.passages.markers.map(({ range }) => range);
  const protection = anchorRanges.length ? protectPfm(markdownLf, anchorRanges, base.ranges) : base;

  const readProjection = () => prepareReading(markdownLf, projection, context, anchorRanges);

  return {
    protection,
    projection,
    titleHeading: leadingHeading(markdownLf, projection),
    read: () => readProjection().content,
    readProjection,
  } as const;
}

export type PfmDocument = ReturnType<typeof projectPfm>;
