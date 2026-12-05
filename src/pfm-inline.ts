import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import { resolveNoteLink } from "./pfm-links";
import {
  range,
  walk,
  type InlineSpan,
  type NoteContext,
  type PfmProjection,
  type SourceRange,
} from "./pfm-tree";

export function escapedTextStart(cursor: Cursor) {
  const { start, source } = cursor;

  // The parser starts a new text node after a consumed escape.
  return source[start - 1] === "\\" && /[\p{P}\p{S}]/u.test(source[start]);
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

function ambiguousLinkLabel(cursor: Cursor, content: SourceRange, text: string) {
  const escapesAt = new Set<number>();
  const code: SourceRange[] = [];

  walk(cursor, (kind, node) => {
    if (kind === "code_span") {
      code.push(range(node.start, node.end));

      return false;
    }

    const offset = node.start - 1 - content.fromUtf16;

    if (kind === "text" && escapedTextStart(node)) {
      if (offset >= 0) {
        escapesAt.add(offset);
      }
    }

    return true;
  });

  return hasAmbiguousCharacter(text, escapesAt, code, content.fromUtf16);
}

function hasAmbiguousCharacter(
  text: string,
  escapesAt: Set<number>,
  code: SourceRange[],
  labelStart: number,
) {
  for (const { index } of text.matchAll(/[\\[\]]|&(?=(?:#\w+|\w+);)/g)) {
    if (escapesAt.has(index) || escapesAt.has(index - 1)) {
      continue;
    }

    const at = index + labelStart;

    if (!code.some((span) => span.fromUtf16 <= at && at < span.toUtf16)) {
      return true;
    }
  }

  return false;
}

function visibleLink(
  cursor: Cursor,
  content: SourceRange,
  text: string,
  context: NoteContext,
): InlineSpan | undefined {
  const href = v.safeParse(v.string(), cursor.meta()?.href);

  if (!href.success || ambiguousLinkLabel(cursor, content, text)) {
    return undefined;
  }

  return {
    kind: "link",
    range: range(cursor.start, cursor.end),
    content,
    target: resolveNoteLink(context, href.output),
  };
}

function inlineText(cursor: Cursor) {
  if (cursor.value_start <= cursor.start || cursor.value_end >= cursor.end) {
    return undefined;
  }

  const text = cursor.source.slice(cursor.value_start, cursor.value_end);

  return text && !text.includes("\n") ? text : undefined;
}

function emphasisSpan(
  cursor: Cursor,
  kind: "emphasis" | "strong_emphasis",
  content: SourceRange,
  parentEnd: number,
): InlineSpan {
  const pipe = cursor.end < parentEnd && cursor.source[cursor.end] === "|";

  return {
    kind: kind === "emphasis" ? "emphasis" : "strong",
    range: range(cursor.start, cursor.end + Number(pipe)),
    content,
  };
}

export function visibleInline(
  cursor: Cursor,
  kind: string,
  context: NoteContext,
  parentEnd: number,
): InlineSpan | undefined {
  const text = inlineText(cursor);

  if (!text) {
    return undefined;
  }

  const content = range(cursor.value_start, cursor.value_end);
  const outer = range(cursor.start, cursor.end);

  switch (kind) {
    case "emphasis":
    case "strong_emphasis":
      return emphasisSpan(cursor, kind, content, parentEnd);
    case "code_span":
      return text.trim() === text && cursor.source[cursor.start] === "`"
        ? { kind: "code", range: outer, content }
        : undefined;
    case "link":
      return visibleLink(cursor, content, text, context);
  }
}
