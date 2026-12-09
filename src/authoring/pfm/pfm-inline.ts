import type { Cursor } from "@mdsvex/parse/cursor";
import type { PfmLink } from "./pfm-references";
import { range, type InlineSpan, type SourceRange } from "./pfm-tree";

export function escapedTextStart(cursor: Cursor) {
  const { start, source } = cursor;

  // The parser starts a new text node after a consumed escape.
  return source[start - 1] === "\\" && /[\p{P}\p{S}]/u.test(source[start]);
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

function visibleCode(cursor: Cursor, text: string, content: SourceRange): InlineSpan | undefined {
  if (text.trim() === text && cursor.source[cursor.start] === "`") {
    return { kind: "code", range: range(cursor.start, cursor.end), content };
  }
}

export function visibleInline(
  cursor: Cursor,
  kind: string,
  parentEnd: number,
  link?: PfmLink,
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
      return visibleCode(cursor, text, content);
    case "link":
      return link && { kind: "link", range: outer, content, target: link.target };
  }
}
