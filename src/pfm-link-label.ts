import { parsePfmSyntax } from "./pfm";
import { protectPfm } from "./pfm-protection";
import { needsIntrawordMarker } from "./pfm-serialization";
import { range, replaceRanges, walk, type SourceRange } from "./pfm-tree";

type Label = { text: string; markup: readonly SourceRange[] };

type Placement = { text: string; span: SourceRange };

const inlineFormatting = new Set([
  "emphasis",
  "strong_emphasis",
  "strikethrough",
  "subscript",
  "superscript",
]);

function readLabel({ text, span }: Placement): Label {
  // A prose prefix keeps block syntax in the label from changing the inline parse.
  const label = text.slice(span.fromUtf16, span.toUtf16);
  const prose = "x " + label;
  const { ranges: concealed } = protectPfm(prose);
  const markup = concealed.map(({ fromUtf16, toUtf16 }) => range(fromUtf16 - 2, toUtf16 - 2));
  const syntax = parsePfmSyntax(prose, concealed);

  walk(syntax, (kind, { start, end, value_start: from, value_end: to }) => {
    switch (kind) {
      case "code_span":
      case "image":
        markup.push(range(start - 2, end - 2));

        return false;
    }

    if (inlineFormatting.has(kind)) {
      markup.push(range(start - 2, from - 2), range(to - 2, end - 2));
    }

    return true;
  });

  return { text: label, markup };
}

function blockEscape({ text, span }: Placement) {
  const start = span.fromUtf16;
  const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  const containerPrefix = /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?$/;

  if (!containerPrefix.test(before)) return;

  const label = text.slice(start, span.toUtf16);

  const marker =
    /^[ \t]*(?:([-+]|#{1,6})(?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|[-=](?=[-=]*[ \t]*(?:\n|$))|:(?=:))/.exec(
      label,
    );

  return marker ? marker[0].length - 1 : undefined;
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

function emphasisEdges(label: Label) {
  return {
    opens: /^(?:[_*]|~~)/.test(label.text) && label.markup.some(({ fromUtf16 }) => fromUtf16 === 0),
    closes:
      /(?:[_*]|~~)$/.test(label.text) &&
      label.markup.some(({ toUtf16 }) => toUtf16 === label.text.length),
  };
}

function marker(neighbor: string | undefined, atEmphasis: boolean) {
  return atEmphasis && needsIntrawordMarker(neighbor) ? "|" : "";
}

function surroundEmphasis(placement: Placement, label: Label, escaped: string) {
  const { text, span } = placement;
  const preceding = text.slice(0, span.fromUtf16).match(/.$/su)?.[0];
  const following = text.slice(span.toUtf16).match(/^./su)?.[0];
  const { opens, closes } = emphasisEdges(label);

  return marker(preceding, opens) + escaped + marker(following, closes);
}

export function serializeUnwrappedLabel(placement: Placement) {
  const label = readLabel(placement);
  const escapes = escapesInLabel(label);
  const block = blockEscape(placement);

  if (block !== undefined) escapes.add(block);

  const escaped = replaceRanges(
    label.text,
    [...escapes].sort((a, b) => a - b).map((at) => ({ span: range(at, at), replace: () => "\\" })),
  );

  if (escaped === undefined) throw new Error("Overlapping label escapes");

  return surroundEmphasis(placement, label, escaped);
}
