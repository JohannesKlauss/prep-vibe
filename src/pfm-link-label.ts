import type { Cursor } from "@mdsvex/parse/cursor";
import { inlineDelimiterEnd, needsIntrawordMarker } from "./pfm-serialization";
import { range, replaceRanges, walk, type SourceRange } from "./pfm-tree";

export type LabelPlacement = { text: string; span: SourceRange };

const containerPrefix = /^[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*/;

const blockMarker =
  /^[ \t]*(?:([-+*]|#{1,6})(?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|[-=](?=[-=]*[ \t]*$)|:(?=:)|>)/;

function markerOffset(text: string, from: number) {
  const end = text.indexOf("\n", from);
  const marker = blockMarker.exec(text.slice(from, end < 0 ? undefined : end));

  return marker ? from + marker[0].length - 1 : undefined;
}

function quoteMarkers(prefix: string) {
  return [...prefix.matchAll(/>[ \t]*/g)];
}

function continuationStart(text: string, start: number, quoteDepth: number) {
  const prefix = /^[ \t]*(?:>[ \t]*)*/.exec(text.slice(start))?.[0] ?? "";
  const quote = quoteMarkers(prefix).slice(0, quoteDepth).at(-1);

  return start + (quote ? quote.index + quote[0].length : 0);
}

export function linkBlockEscapes({ text, span }: LabelPlacement) {
  const start = span.fromUtf16;
  const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  const container = containerPrefix.exec(before)?.[0] ?? "";
  const quoteDepth = quoteMarkers(container).length;
  const starts = container.length === before.length ? [start] : [];

  for (const { index } of text.slice(start, span.toUtf16).matchAll(/\n/g)) {
    starts.push(continuationStart(text, start + index + 1, quoteDepth));
  }

  return starts.map((from) => markerOffset(text, from)).filter((offset) => offset !== undefined);
}

export function exposesBlockMarker({ text, span }: LabelPlacement) {
  const at = span.fromUtf16;

  if (text.slice(at, span.toUtf16).trim()) return;

  const before = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
  const marker = before.replace(containerPrefix, "");
  const from = at - marker.length;
  const line = text.slice(from).split("\n", 1)[0].trimEnd();

  if (/^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
    // Escaping the last delimiter also keeps PFM from consuming it as emphasis.
    const last = from + line.length - 1;

    return last >= span.toUtf16 ? { escapeAt: last } : { separateAt: at };
  }

  if (
    /^(?:#{1,6}|\d{1,9}[.)]|:{2,}|[-+=*]+)$/.test(marker) &&
    markerOffset(text, from) !== undefined
  ) {
    return { separateAt: at };
  }
}

export type InlineMarkup = { span: SourceRange; ranges: SourceRange[]; delimiter: boolean };

const inlineFormatting = new Set([
  "emphasis",
  "strong_emphasis",
  "strikethrough",
  "subscript",
  "superscript",
]);

const wholeInlineMarkup = new Set(["code_span", "image", "hard_break"]);

type InlineNode = { kind: string; cursor: Cursor; parentEnd: number; offset?: number };

export function recordInlineMarkup(
  markup: InlineMarkup[],
  { kind, cursor, parentEnd, offset = 0 }: InlineNode,
) {
  const { start, value_start: from, value_end: to } = cursor;
  const span = range(start + offset, inlineDelimiterEnd(kind, cursor, parentEnd) + offset);

  if (inlineFormatting.has(kind)) {
    markup.push({
      span,
      ranges: [range(span.fromUtf16, from + offset), range(to + offset, span.toUtf16)],
      delimiter: true,
    });
  } else if (wholeInlineMarkup.has(kind)) {
    markup.push({ span, ranges: [span], delimiter: kind === "code_span" });
  }
}

export function readInlineMarkup(syntax: Cursor, offset = 0) {
  const markup: InlineMarkup[] = [];

  walk(syntax, (kind, cursor, parent) => {
    recordInlineMarkup(markup, { kind, cursor, parentEnd: parent.end, offset });

    return kind !== "code_span" && kind !== "image";
  });

  return markup;
}

function isQuoteContinuation(text: string, index: number) {
  const line = text.lastIndexOf("\n", index - 1);

  return line >= 0 && /^[ \t]*(?:>[ \t]*)*$/.test(text.slice(line + 1, index));
}

type Label = {
  text: string;
  markup: readonly SourceRange[];
  span: SourceRange;
  beforeLink: boolean;
};

function literalEscapes({ text, span, beforeLink }: Label) {
  const offsets = [];
  const escapeBang = beforeLink ? text.length - 1 : -1;

  for (const { index, 0: character } of text.matchAll(/\\[\p{P}\p{S}]|[!\\_`*~$[\]{}<>^|]/gu)) {
    if (character.length > 1) continue;

    if (character === ">" && isQuoteContinuation(text, index)) continue;

    if (character === "!" && index !== escapeBang) continue;

    offsets.push(span.fromUtf16 + index);
  }

  return offsets;
}

export function serializeUnwrappedLabel(label: Label, blockEscapes: readonly number[]) {
  const escapes = new Set([...literalEscapes(label), ...blockEscapes]);

  const positions = [...escapes].filter(
    (at) => !label.markup.some(({ fromUtf16, toUtf16 }) => fromUtf16 <= at && at < toUtf16),
  );

  const escaped = replaceRanges(
    label.text,
    positions
      .sort((a, b) => a - b)
      .map((at) => {
        const index = at - label.span.fromUtf16;

        return { span: range(index, index), replace: () => "\\" };
      }),
  );

  if (escaped === undefined) throw new Error("Overlapping label escapes");

  return escaped;
}

type JoiningEdge = {
  text: string;
  at: number;
  closes: boolean;
  opens: boolean;
  escapeFollowingPipe: boolean;
  preservePrecedingPipe: boolean;
};

type InlineNeighbor = { character: string; formatted: boolean };

function isAuthoredMarker({ character, formatted }: InlineNeighbor) {
  return formatted && /[_*~]/.test(character);
}

function separateCode(left: InlineNeighbor, right: InlineNeighbor) {
  const adjacentTicks = left.character + right.character === "``";

  return adjacentTicks && (left.formatted || right.formatted) ? "\u2060" : "";
}

function joinFormatting(left: InlineNeighbor, right: InlineNeighbor, pipe: string) {
  if (!isAuthoredMarker(left)) return "";

  if (right.character === "|" && pipe) return pipe;

  const canMerge = right.formatted || left.character === "~";
  const sameMarker = left.character === right.character && canMerge;

  return sameMarker || needsIntrawordMarker(right.character) ? "|" : "";
}

function precedingPipeMarker({ text, at, preservePrecedingPipe }: JoiningEdge) {
  if (!preservePrecedingPipe) return "";

  const pipe = at - 1;
  let start = pipe;

  while (text[start - 1] === "\\") start -= 1;

  return (pipe - start) % 2 === 0 ? "|" : "";
}

export function joinInline(edge: JoiningEdge) {
  const { text, at, closes, opens, escapeFollowingPipe } = edge;
  const left = { character: text.slice(0, at).match(/.$/su)?.[0] ?? "", formatted: closes };
  const right = { character: text.slice(at).match(/^./su)?.[0] ?? "", formatted: opens };

  return (
    separateCode(left, right) ||
    joinFormatting(left, right, escapeFollowingPipe ? "\\" : "") ||
    joinFormatting(right, left, precedingPipeMarker(edge))
  );
}
