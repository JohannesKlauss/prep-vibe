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

function lineStart({ text, span }: LabelPlacement) {
  return text.lastIndexOf("\n", span.fromUtf16 - 1) + 1;
}

type LabelLine = { line: string; span: SourceRange; from: number };

function crossedRule({ line, span, from }: LabelLine) {
  if (from >= span.fromUtf16 || !/^(?:-[ \t]*){3,}$/.test(line)) return [];

  const labelOnLine = line.slice(span.fromUtf16 - from, span.toUtf16 - from);
  const hyphen = labelOnLine.indexOf("-");

  return hyphen < 0 ? [] : [span.fromUtf16 + hyphen];
}

function closingHeadingHashes({ line, span, from }: LabelLine) {
  const closing = /[ \t](#+)[ \t]*$/.exec(line);

  if (!closing) return [];

  const first = from + closing.index + 1;

  if (first === span.toUtf16 && first > span.fromUtf16) return [first];

  const at = Math.max(first, span.fromUtf16);

  return at < Math.min(span.toUtf16, first + closing[1].length) ? [at] : [];
}

function headingHashes(line: LabelLine) {
  const opening = /^#{1,6}(?=[ \t])/.exec(line.line)?.[0];

  if (!opening) return [];

  const { from, span } = line;
  const seam = span.fromUtf16;

  return from < seam && seam < from + opening.length ? [seam] : closingHeadingHashes(line);
}

export function linkBlockEscapes({ text, span }: LabelPlacement) {
  const start = span.fromUtf16;
  const from = lineStart({ text, span });
  const before = text.slice(from, start);
  const container = containerPrefix.exec(before)?.[0] ?? "";
  const quoteDepth = quoteMarkers(container).length;
  const starts = container.length === before.length ? [start] : [];

  for (const { index } of text.slice(start, span.toUtf16).matchAll(/\n/g)) {
    starts.push(continuationStart(text, start + index + 1, quoteDepth));
  }

  const content = from + container.length;
  const line = { from: content, span, line: text.slice(content).split("\n", 1)[0] };

  return [
    ...starts.flatMap((at) => {
      const marker = markerOffset(text, at);

      return marker === undefined ? [] : [marker];
    }),
    ...crossedRule(line),
    ...headingHashes(line),
    ...joinedEntityEscapes({ text, span }),
  ];
}

type BlockProtection = { kind: "escape" | "separate"; at: number };

export function exposesIndentedCode({ text, span }: LabelPlacement): BlockProtection | undefined {
  const before = text.slice(lineStart({ text, span }), span.fromUtf16);
  const indentation = /^[ \t]*$/.test(before) ? before : before.replace(containerPrefix, "");
  const label = text.slice(span.fromUtf16, span.toUtf16);

  if (!/^ {0,3}$/.test(indentation) || !label.trim()) return;

  if (/^(?: {4}| {0,3}\t)/.test(indentation + label)) {
    return { kind: "separate", at: span.fromUtf16 };
  }
}

export function exposesBlockMarker({ text, span }: LabelPlacement): BlockProtection | undefined {
  const at = span.fromUtf16;

  if (text.slice(at, span.toUtf16).trim()) return;

  const before = text.slice(lineStart({ text, span }), at);
  const marker = before.replace(containerPrefix, "");
  const from = at - marker.length;
  const line = text.slice(from).split("\n", 1)[0].trimEnd();

  if (/^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
    // Escaping the last delimiter also keeps PFM from consuming it as emphasis.
    const last = from + line.length - 1;

    return last >= span.toUtf16 ? { kind: "escape", at: last } : { kind: "separate", at };
  }

  if (
    /^(?:#{1,6}|\d{1,9}[.)]|:{2,}|[-+=*]+)$/.test(marker) &&
    markerOffset(text, from) !== undefined
  ) {
    return { kind: "separate", at };
  }
}

type EntitySeam = { text: string; start: number; seam: number };

function entityCrosses({ text, start, seam }: EntitySeam) {
  if (start < 0 || escapedAt({ text, at: start })) return false;

  const entity = /^&(?:[a-z][a-z0-9]{1,31}|#(?:x[\da-f]{1,6}|\d{1,7}));/i.exec(text.slice(start));

  return Boolean(entity && start + entity[0].length > seam);
}

export function exposesEntity({ text, span }: LabelPlacement): BlockProtection | undefined {
  const at = span.fromUtf16;

  if (at === 0) return;

  const start = text.lastIndexOf("&", at - 1);

  if (entityCrosses({ text, start, seam: at })) return { kind: "separate", at };
}

function joinedEntityEscapes({ text, span }: LabelPlacement) {
  const ampersand = text.slice(span.fromUtf16, span.toUtf16).lastIndexOf("&");
  const at = span.fromUtf16 + ampersand;

  return ampersand >= 0 && entityCrosses({ text, start: at, seam: span.toUtf16 }) ? [at] : [];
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

function escapedAt({ text, at }: Pick<JoiningEdge, "text" | "at">) {
  let start = at;

  while (text[start - 1] === "\\") start -= 1;

  return (at - start) % 2 === 1;
}

function precedingPipeMarker({ text, at, preservePrecedingPipe }: JoiningEdge) {
  return preservePrecedingPipe && !escapedAt({ text, at: at - 1 }) ? "|" : "";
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
