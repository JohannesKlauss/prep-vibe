import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import type { PfmDocument } from "../pfm/pfm";
import { range, type DirectiveSpan, type SourceRange } from "../pfm/pfm-tree";

export const blockAnchor = v.pipe(v.string(), v.uuid(), v.toLowerCase(), v.brand("BlockAnchor"));

export type BlockAnchor = v.InferOutput<typeof blockAnchor>;

export function newBlockAnchor(): BlockAnchor {
  return v.parse(blockAnchor, crypto.randomUUID());
}

export type BlockTarget = {
  kind: "paragraph" | "section" | "directive";
  range: SourceRange;
  focusFromUtf16: number;
  anchor: Option.Option<BlockAnchor>;
};

export function blockAnchorFromComment(comment: string) {
  const match = /^<!-- prep-vibe:block ([0-9a-f-]+) -->$/i.exec(comment);
  const parsed = v.safeParse(blockAnchor, match?.[1]);

  return parsed.success ? parsed.output : undefined;
}

export function serializeBlockAnchor(anchor: BlockAnchor) {
  return `<!-- prep-vibe:block ${anchor} -->`;
}

function lineStart(source: string, start: number) {
  return start === 0 ? 0 : source.lastIndexOf("\n", start - 1) + 1;
}

function standaloneAnchor(cursor: Cursor, source: string) {
  const start = lineStart(source, cursor.start);
  const newline = source.indexOf("\n", cursor.end);
  const end = newline < 0 ? source.length : newline + 1;
  const anchor = blockAnchorFromComment(source.slice(cursor.start, cursor.end));

  if (!anchor) {
    return undefined;
  }

  if (!/^ {0,3}$/.test(source.slice(start, cursor.start)) || source.slice(cursor.end, end).trim()) {
    return undefined;
  }

  return { anchor, range: range(start, end) };
}

function rootTarget(
  cursor: Cursor,
  kind: string,
  directive?: DirectiveSpan,
): BlockTarget | undefined {
  const start = lineStart(cursor.source, cursor.start);
  const span = range(start, cursor.end);

  if (directive?.range.toUtf16 === cursor.end) {
    return {
      kind: "directive",
      range: span,
      focusFromUtf16: directive.title.fromUtf16,
      anchor: Option.none(),
    };
  }

  if (kind === "paragraph") {
    return { kind, range: span, focusFromUtf16: cursor.start, anchor: Option.none() };
  }

  if (kind === "heading") {
    return {
      kind: "section",
      range: span,
      focusFromUtf16: cursor.value_start,
      anchor: Option.none(),
    };
  }
}

type Marker = NonNullable<ReturnType<typeof standaloneAnchor>>;

export type BlockIndex = {
  readonly targets: readonly BlockTarget[];
  readonly markers: readonly Marker[];
  readonly protectedMarkers: readonly Marker[];
  readonly anchorsByNode: ReadonlyMap<number, BlockAnchor>;
};

type AttachedAnchors = { protectedMarkers: Marker[]; anchorsByNode: Map<number, BlockAnchor> };

type Section = { target: BlockTarget; level: number };

type PassageNode = { target: BlockTarget | undefined; marker: Marker | undefined };

export function collectBlockTargets(
  cursor: Cursor,
  source: string,
  directives: readonly DirectiveSpan[],
): BlockIndex {
  const targets: BlockTarget[] = [];
  const markers: Marker[] = [];
  const anchors: AttachedAnchors = { protectedMarkers: [], anchorsByNode: new Map() };

  const directivesAt = new Map(
    directives.map((directive) => [directive.range.fromUtf16, directive]),
  );

  const sections: Section[] = [];
  let previous: Marker | undefined;
  let sectionEnd = 0;

  const root = cursor.index;

  for (const index of cursor.children()) {
    cursor.move_to(index);
    const kind = kind_to_string(cursor.kind);

    if (kind === "line_break") {
      continue;
    }

    const target = rootTarget(cursor, kind, directivesAt.get(cursor.start));
    const marker = kind === "html_comment" ? standaloneAnchor(cursor, source) : undefined;

    recordProtectedMarker(anchors, previous, cursor, { target, marker });

    if (target) {
      recordSection(sections, target, cursor.extra, sectionEnd);
      targets.push(target);
    }

    if (marker) {
      markers.push(marker);
    } else {
      sectionEnd = cursor.end;
    }

    previous = marker;
  }

  if (previous) {
    anchors.protectedMarkers.push(previous);
  }

  for (const section of sections) {
    finishSection(section, sectionEnd);
  }

  cursor.move_to(root);

  return { targets, markers, ...anchors };
}

function recordProtectedMarker(
  { protectedMarkers, anchorsByNode }: AttachedAnchors,
  marker: Marker | undefined,
  cursor: Cursor,
  { marker: nextMarker, target }: PassageNode,
) {
  if (!marker) {
    return;
  }

  const nextStart = lineStart(cursor.source, cursor.start);

  if (nextMarker || marker.range.toUtf16 !== nextStart) {
    protectedMarkers.push(marker);

    return;
  }

  if (target) {
    target.anchor = Option.some(marker.anchor);
    anchorsByNode.set(cursor.index, marker.anchor);
    protectedMarkers.push(marker);
  }
}

function recordSection(
  sections: Section[],
  target: BlockTarget,
  level: number,
  previousEnd: number,
) {
  if (target.kind !== "section") {
    return;
  }

  while (sections.at(-1) && sections[sections.length - 1].level >= level) {
    finishSection(sections.pop(), previousEnd);
  }

  sections.push({ target, level });
}

function finishSection(section: Section | undefined, end: number) {
  if (section) {
    section.target.range = range(section.target.range.fromUtf16, end);
  }
}

export function readBlockTargets(document: PfmDocument): readonly BlockTarget[] {
  return document.projection.passages.targets;
}

export function resolveBlockAnchor(
  { targets, markers }: BlockIndex,
  anchor: BlockAnchor,
): Result.Result<Option.Option<BlockTarget>, "ambiguous-anchor"> {
  if (markers.filter((marker) => marker.anchor === anchor).length > 1) {
    return Result.fail("ambiguous-anchor");
  }

  const found = targets.find(
    (target) => Option.isSome(target.anchor) && target.anchor.value === anchor,
  );

  return Result.succeed(found ? Option.some(found) : Option.none());
}
