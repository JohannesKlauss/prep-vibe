import type { Cursor } from "@mdsvex/parse/cursor";
import type { SourceRange } from "./pfm";

type InlinePfm = { source: string; content: SourceRange };

export type PfmInlineAction = "strong" | "emphasis" | "inline-code";

function surround(content: string, before: string, after: string): InlinePfm {
  return {
    source: before + content + after,
    content: { fromUtf16: before.length, toUtf16: before.length + content.length },
  };
}

export function escapePfmText(content: string) {
  return content.replace(/[\\_`*~$[\]{}<>^|:]|&(?=(?:#\w+|\w+);)/g, "\\$&");
}

const pipeDelimited = new Set(["emphasis", "strong_emphasis", "strikethrough", "subscript"]);

export function inlineDelimiterEnd(kind: string, cursor: Cursor, parentEnd: number) {
  const { end, source } = cursor;
  const pipe = end < parentEnd && source[end] === "|";

  return end + Number(pipe && pipeDelimited.has(kind));
}

export function needsIntrawordMarker(character: string | undefined) {
  return (
    !!character &&
    (character.length > 1 ||
      !/[\s\p{P}\p{S}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
        character,
      ))
  );
}

export function serializePfmInline(
  action: PfmInlineAction,
  content: string,
  contentType: "text" | "pfm" = "text",
  neighbors?: { before: string; after: string },
): InlinePfm {
  const serialize = contentType === "text" ? escapePfmText : (text: string) => text;

  if (action === "inline-code") {
    let count = 1;

    for (const match of content.matchAll(/`+/g)) {
      count = Math.max(count, match[0].length + 1);
    }

    const delimiter = "`".repeat(count);
    const padding = /^[ `]|[ `]$/.test(content) && !!content.trim() ? " " : "";

    return surround(content, delimiter + padding, padding + delimiter);
  }

  const delimiter = action === "strong" ? "*" : "_";
  const text = content.trim();

  if (!content) {
    return surround("", delimiter, delimiter);
  }

  if (!text || text.includes("\n")) {
    return surround(serialize(content), "", "");
  }

  const from = content.indexOf(text);
  const before = content.slice(0, from);
  const after = content.slice(from + text.length);

  const opening =
    !before && needsIntrawordMarker(neighbors?.before.match(/.$/su)?.[0])
      ? "|" + delimiter
      : delimiter;

  const closing =
    !after && needsIntrawordMarker(neighbors?.after.match(/^./su)?.[0])
      ? delimiter + "|"
      : delimiter;

  return surround(serialize(text), before + opening, closing + after);
}

export function serializePfmLink(
  label: string,
  destination: string,
  labelType: "text" | "pfm" = "text",
): InlinePfm {
  const target = destination.replace(/[<>{}\\\r\n]/g, encodeURIComponent);

  return surround(labelType === "text" ? escapePfmText(label) : label, "[", `](<${target}>)`);
}
