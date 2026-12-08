import { Cursor } from "@mdsvex/parse/cursor";
import { parse_markdown_svelte } from "@mdsvex/parse";
import { type SourceRange, walk } from "./pfm-tree";

const formatting = new Set(["emphasis", "strong_emphasis", "strikethrough"]);
const verbatim = new Set(["code_span", "html", "image"]);
const inlineDelimiter = /[*_`~]+/g;
const blockPrefix = /^[\t ]*(?:>[\t ]*)*(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)?$/;
const blockMarker = /^(?:#{1,6}(?=[\t ]|$)|>|[-+*](?=[\t ]|$)|[-=]+[\t ]*$|:{3,}|~{3,}|`{3,})/;
const thematicBreak = /^(?:-(?:[\t ]*-){2,}|\*(?:[\t ]*\*){2,}|_(?:[\t ]*_){2,})[\t ]*$/;

function formattedDelimiters(label: string) {
  const prefix = "x ";
  const { nodes, source } = parse_markdown_svelte(prefix + label);
  const marks = new Set<number>();

  function mark(from: number, to: number) {
    for (let at = from; at < to; at += 1) marks.add(at - prefix.length);
  }

  walk(new Cursor(nodes, source), (kind, cursor) => {
    if (verbatim.has(kind)) {
      mark(cursor.start, cursor.end);

      return false;
    }

    if (formatting.has(kind)) {
      mark(cursor.start, cursor.value_start);
      mark(cursor.value_end, cursor.end);
    }

    return true;
  });

  return marks;
}

function escaped(label: string, index: number) {
  let start = index;

  while (label[start - 1] === "\\") start -= 1;

  return (index - start) % 2 !== 0;
}

function inlineEscapes(label: string) {
  if (!label.match(inlineDelimiter)) return [];

  const marks = formattedDelimiters(label);
  const escapes: number[] = [];

  for (const { index, 0: delimiters } of label.matchAll(inlineDelimiter)) {
    for (let at = index; at < index + delimiters.length; at += 1) {
      if (!marks.has(at) && !escaped(label, at)) escapes.push(at);
    }
  }

  return escapes;
}

function blockEscape(source: string, span: SourceRange, label: string) {
  const start = source.lastIndexOf("\n", span.fromUtf16 - 1) + 1;

  if (!blockPrefix.test(source.slice(start, span.fromUtf16))) return;

  const nextBreak = source.indexOf("\n", span.toUtf16);
  const suffix = source.slice(span.toUtf16, nextBreak === -1 ? source.length : nextBreak);
  const marker = lineMarker((label + suffix).split("\n", 1)[0]);

  if (marker !== undefined && marker < label.length) return marker;
}

function lineMarker(line: string) {
  const leading = line.match(/^[\t ]*/)?.[0].length ?? 0;
  const content = line.slice(leading);
  const numberedList = content.match(/^\d{1,9}(?=[.)](?:[\t ]|$))/);

  if (numberedList) return leading + numberedList[0].length;

  if (blockMarker.test(content) || thematicBreak.test(content)) return leading;
}

export function unlinkLabelEscapes(source: string, span: SourceRange, label: SourceRange) {
  const text = source.slice(label.fromUtf16, label.toUtf16);
  const escapedPositions = new Set(inlineEscapes(text));
  const block = blockEscape(source, span, text);

  if (block !== undefined) escapedPositions.add(block);

  return [...escapedPositions].map((at) => at + label.fromUtf16);
}
