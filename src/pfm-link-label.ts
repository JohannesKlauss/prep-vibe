import { parsePfmSyntax } from "./pfm";
import { protectPfm } from "./pfm-protection";
import { inlineDelimiterEnd, needsIntrawordMarker } from "./pfm-serialization";
import { range, replaceRanges, walk, type SourceRange } from "./pfm-tree";

export type LabelPlacement = { text: string; span: SourceRange };

const containerPrefix = /^[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*/;

const blockMarker =
  /^[ \t]*(?:([-+]|#{1,6})(?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|[-=](?=[-=]*[ \t]*$)|:(?=:)|>)/;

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

type Label = { text: string; markup: readonly SourceRange[] };

const inlineFormatting = new Set([
  "emphasis",
  "strong_emphasis",
  "strikethrough",
  "subscript",
  "superscript",
]);

function readLabel({ text, span }: LabelPlacement): Label {
  // A prose prefix keeps block syntax in the label from changing the inline parse.
  const label = text.slice(span.fromUtf16, span.toUtf16);
  const prose = "x " + label;
  const { ranges: concealed } = protectPfm(prose);
  const markup = concealed.map(({ fromUtf16, toUtf16 }) => range(fromUtf16 - 2, toUtf16 - 2));
  const syntax = parsePfmSyntax(prose, concealed);

  walk(syntax, (kind, cursor, parent) => {
    const { start, end, value_start: from, value_end: to } = cursor;

    switch (kind) {
      case "code_span":
      case "image":
        markup.push(range(start - 2, end - 2));

        return false;
    }

    if (inlineFormatting.has(kind)) {
      markup.push(
        range(start - 2, from - 2),
        range(to - 2, inlineDelimiterEnd(kind, cursor, parent.end) - 2),
      );
    }

    return true;
  });

  return { text: label, markup };
}

function isQuoteContinuation(label: Label, index: number) {
  const line = label.text.lastIndexOf("\n", index - 1);

  return line >= 0 && /^[ \t]*(?:>[ \t]*)*$/.test(label.text.slice(line + 1, index));
}

function escapesInLabel(label: Label) {
  const escapes = new Set<number>();

  for (const { index, 0: character } of label.text.matchAll(
    /\\[\p{P}\p{S}]|[\\_`*~$[\]{}<>^|]/gu,
  )) {
    if (character.length > 1) continue;

    if (character === ">" && isQuoteContinuation(label, index)) continue;

    if (label.markup.some(({ fromUtf16, toUtf16 }) => fromUtf16 <= index && index < toUtf16))
      continue;

    escapes.add(index);
  }

  return escapes;
}

function keepCodeSpansApart(at: number, separated: Set<number>) {
  if (separated.has(at)) return "";

  separated.add(at);

  return "\u2060";
}

function edgeDecoration(
  neighbor: string | undefined,
  delimiter: string | undefined,
  at: number,
  separated: Set<number>,
) {
  if (neighbor === "`" && delimiter === "`") return keepCodeSpansApart(at, separated);

  return delimiter && /[_*~]/.test(delimiter) && needsIntrawordMarker(neighbor) ? "|" : "";
}

function surroundLabel(
  { text, span }: LabelPlacement,
  label: Label,
  escaped: string,
  separated: Set<number>,
) {
  const preceding = text.slice(0, span.fromUtf16).match(/.$/su)?.[0];
  const following = text.slice(span.toUtf16).match(/^./su)?.[0];
  const opens = label.markup.some(({ fromUtf16 }) => fromUtf16 === 0);
  const closes = label.markup.some(({ toUtf16 }) => toUtf16 === label.text.length);

  return (
    edgeDecoration(preceding, opens ? label.text[0] : undefined, span.fromUtf16, separated) +
    escaped +
    edgeDecoration(following, closes ? label.text.at(-1) : undefined, span.toUtf16, separated)
  );
}

export function serializeUnwrappedLabel(
  placement: LabelPlacement,
  blockEscapes: readonly number[],
  separated: Set<number>,
) {
  const label = readLabel(placement);
  const escapes = escapesInLabel(label);

  for (const offset of blockEscapes) {
    const index = offset - placement.span.fromUtf16;

    if (!label.markup.some(({ fromUtf16, toUtf16 }) => fromUtf16 <= index && index < toUtf16)) {
      escapes.add(index);
    }
  }

  const escaped = replaceRanges(
    label.text,
    [...escapes].sort((a, b) => a - b).map((at) => ({ span: range(at, at), replace: () => "\\" })),
  );

  if (escaped === undefined) throw new Error("Overlapping label escapes");

  return surroundLabel(placement, label, escaped, separated);
}
