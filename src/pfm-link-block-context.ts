import type { SourceRange } from "./pfm-tree";

export type LabelPlacement = { text: string; span: SourceRange };

const containerPrefix = /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?$/;

const blockMarker =
  /^[ \t]*(?:([-+]|#{1,6})(?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|[-=](?=[-=]*[ \t]*$)|:(?=:)|>)/;

function markerOffset(text: string, from: number) {
  const end = text.indexOf("\n", from);
  const marker = blockMarker.exec(text.slice(from, end < 0 ? undefined : end));

  return marker ? from + marker[0].length - 1 : undefined;
}

function leadingQuotes(line: string) {
  const quotePrefix = /^[ \t]*(?:>[ \t]*)*/.exec(line)?.[0] ?? "";

  return [...quotePrefix.matchAll(/>[ \t]*/g)];
}

function continuationStart(text: string, start: number, quoteDepth: number) {
  const quote = leadingQuotes(text.slice(start)).slice(0, quoteDepth).at(-1);

  return start + (quote ? quote.index + quote[0].length : 0);
}

export function linkBlockEscapes({ text, span }: LabelPlacement) {
  const start = span.fromUtf16;
  const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  const quoteDepth = leadingQuotes(before).length;
  const starts = containerPrefix.test(before) ? [start] : [];

  for (const { index } of text.slice(start, span.toUtf16).matchAll(/\n/g)) {
    starts.push(continuationStart(text, start + index + 1, quoteDepth));
  }

  return starts.map((from) => markerOffset(text, from)).filter((offset) => offset !== undefined);
}
