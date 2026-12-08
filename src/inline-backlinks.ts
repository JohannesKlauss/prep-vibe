import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type { DeleteRestoreError, ReferenceOccurrence } from "./note-deletion-contract";
import { linkBlockEscapes, type LabelPlacement } from "./pfm-link-block-context";
import { serializeUnwrappedLabel } from "./pfm-link-label";
import { sourceReferences } from "./pfm-references";
import { range, replaceRanges, type SourceRange } from "./pfm-tree";

type InlineLink = { span: SourceRange; label: SourceRange };

type ComposedLink = InlineLink & { placement: LabelPlacement };

function disjointLinks(references: ReturnType<typeof sourceReferences>) {
  const links: InlineLink[] = [];

  for (const { label, span } of references) {
    if (!label || (links.at(-1)?.span.toUtf16 ?? 0) > span.fromUtf16) continue;

    links.push({ label, span });
  }

  return links;
}

function composeLinks(source: Snapshot, links: readonly InlineLink[]) {
  const { markdownLf } = source;

  const composed = replaceRanges(
    markdownLf,
    links.map(({ span, label }) => ({
      span,
      replace: () => markdownLf.slice(label.fromUtf16, label.toUtf16),
    })),
  );

  if (composed === undefined) throw new Error("Overlapping inline backlinks");

  let shift = 0;

  return links.map(({ span, label }): ComposedLink => {
    const length = label.toUtf16 - label.fromUtf16;
    const start = span.fromUtf16 + shift;
    shift += length - (span.toUtf16 - span.fromUtf16);

    return { span, label, placement: { text: composed, span: range(start, start + length) } };
  });
}

function replacement(source: Snapshot, link: ComposedLink, escapes: readonly number[]): RangeEdit {
  const { placement, span, label } = link;
  const labelEnd = placement.span.toUtf16;
  const lastMarker = escapes.at(-1) ?? labelEnd;
  const following = lastMarker > labelEnd ? placement.text.slice(labelEnd, lastMarker) + "\\" : "";

  const insertLf =
    serializeUnwrappedLabel(
      placement,
      escapes.filter((offset) => offset <= labelEnd),
    ) + following;

  const first = source.markdownLf.slice(0, label.fromUtf16).split("\n").length - 1;
  const lineEndings = source.lineEndings.slice(first, first + insertLf.split("\n").length - 1);

  return {
    ...span,
    toUtf16: span.toUtf16 + Math.max(0, lastMarker - labelEnd),
    insertLf,
    lineEndings,
  };
}

function unwrapLinks(source: Snapshot, links: readonly InlineLink[]) {
  const composed = composeLinks(source, links);

  const escapes = [
    ...new Set(composed.flatMap(({ placement }) => linkBlockEscapes(placement))),
  ].sort((a, b) => a - b);

  let cursor = 0;

  return composed.map((link, index) => {
    const next = composed[index + 1]?.placement.span.fromUtf16 ?? Infinity;
    const start = cursor;

    while ((escapes[cursor] ?? Infinity) < next) cursor += 1;

    return replacement(source, link, escapes.slice(start, cursor));
  });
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
  const { path, markdownLf } = source;

  try {
    const references = sourceReferences(markdownLf, { campaign, path }, target);

    const occurrences = references.map(({ kind, span }) => ({
      source: path,
      kind,
      excerpt: markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
    }));

    return Result.succeed({ occurrences, changes: unwrapLinks(source, disjointLinks(references)) });
  } catch {
    return Result.fail({
      kind: "unreadable-notes",
      paths: [path],
      message: "Prep Vibe couldn’t check these notes for references.",
    });
  }
}
