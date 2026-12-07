import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type { DeleteRestoreError, ReferenceOccurrence } from "./note-deletion-contract";
import { parsePfmSyntax } from "./pfm";
import { needsIntrawordMarker } from "./pfm-serialization";
import { sourceReferences } from "./pfm-references";
import { range, replaceRanges, walk, type SourceRange } from "./pfm-tree";

function labelMarkup(label: string) {
  // A prose prefix keeps block syntax in the label from changing the inline parse.
  const ranges: SourceRange[] = [];
  const syntax = parsePfmSyntax("x " + label, []);

  walk(syntax, (kind, node) => {
    const { start, end, value_start: from, value_end: to } = node;

    switch (kind) {
      case "code_span":
      case "image":
        ranges.push(range(start - 2, end - 2));

        return false;
      case "emphasis":
      case "strong_emphasis":
      case "strikethrough":
      case "subscript":
      case "superscript":
        ranges.push(range(start - 2, from - 2), range(to - 2, end - 2));
    }

    return true;
  });

  return ranges;
}

function beginsContainer(line: string) {
  return /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?$/.test(line);
}

function blockEscape(source: string, start: number, label: string) {
  const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);

  if (!beginsContainer(before)) return;

  const marker =
    /^[ \t]*(?:([-+]|#{1,6})(?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|[-=](?=[-=]*[ \t]*(?:\n|$))|:(?=:))/.exec(
      label,
    );

  return marker ? marker[0].length - 1 : undefined;
}

function isQuoteContinuation(label: string, index: number, character: string) {
  const line = label.lastIndexOf("\n", index - 1);

  return (
    character === ">" && line >= 0 && /^[ \t]*(?:>[ \t]*)*$/.test(label.slice(line + 1, index))
  );
}

function literalEscapes(label: string, markup: readonly SourceRange[]) {
  const escapes = new Set<number>();

  for (const { index, 0: character } of label.matchAll(/\\[\p{P}\p{S}]|[\\_`*~$[\]{}<>^|]/gu)) {
    if (character.length > 1 || isQuoteContinuation(label, index, character)) continue;

    if (markup.some(({ fromUtf16, toUtf16 }) => fromUtf16 <= index && index < toUtf16)) continue;

    escapes.add(index);
  }

  return escapes;
}

function emphasisMarkers(
  source: string,
  span: SourceRange,
  label: string,
  markup: readonly SourceRange[],
) {
  const before = source.slice(0, span.fromUtf16).match(/.$/su)?.[0];
  const after = source.slice(span.toUtf16).match(/^./su)?.[0];
  const opens = /^(?:[_*]|~~)/.test(label) && markup.some(({ fromUtf16 }) => fromUtf16 === 0);

  const closes =
    /(?:[_*]|~~)$/.test(label) && markup.some(({ toUtf16 }) => toUtf16 === label.length);

  return {
    before: opens && needsIntrawordMarker(before) ? "|" : "",
    after: closes && needsIntrawordMarker(after) ? "|" : "",
  };
}

function unwrapLabel(source: string, span: SourceRange, label: SourceRange) {
  const text = source.slice(label.fromUtf16, label.toUtf16);
  const markup = labelMarkup(text);
  const escapes = literalEscapes(text, markup);
  const block = blockEscape(source, span.fromUtf16, text);

  if (block !== undefined) escapes.add(block);

  const escaped = replaceRanges(
    text,
    [...escapes]
      .sort((a, b) => a - b)
      .map((at) => ({
        span: range(at, at),
        replace: () => "\\",
      })),
  );

  const markers = emphasisMarkers(source, span, text, markup);

  if (escaped === undefined) throw new Error("Overlapping label escapes");

  return markers.before + escaped + markers.after;
}

export function planInlineBacklinks(
  campaign: Campaign,
  target: NotePath,
  source: Snapshot,
): Result.Result<
  {
    occurrences: readonly ReferenceOccurrence[];
    changes: readonly RangeEdit[];
  },
  DeleteRestoreError
> {
  const { path, markdownLf, lineEndings } = source;
  const occurrences: ReferenceOccurrence[] = [];
  const changes: RangeEdit[] = [];

  try {
    for (const { kind, span, label } of sourceReferences(markdownLf, { campaign, path }, target)) {
      occurrences.push({
        source: path,
        kind,
        excerpt: markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
      });

      if (!label || changes.some((change) => change.toUtf16 > span.fromUtf16)) continue;

      const firstEnding = markdownLf.slice(0, label.fromUtf16).split("\n").length - 1;
      const insertLf = unwrapLabel(markdownLf, span, label);
      changes.push({
        ...span,
        insertLf,
        lineEndings: lineEndings.slice(firstEnding, firstEnding + insertLf.split("\n").length - 1),
      });
    }
  } catch {
    return Result.fail({
      kind: "unreadable-notes",
      paths: [path],
      message: "Prep Vibe couldn’t check these notes for references.",
    });
  }

  return Result.succeed({ occurrences, changes });
}
