import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type { DeleteRestoreError, ReferenceOccurrence } from "./note-deletion-contract";
import { serializeUnwrappedLabel } from "./pfm-link-label";
import { sourceReferences } from "./pfm-references";
import { range, replaceRanges, type SourceRange } from "./pfm-tree";

type InlineLink = { span: SourceRange; label: SourceRange };

function disjointLinks(references: ReturnType<typeof sourceReferences>) {
  const links: InlineLink[] = [];

  for (const { label, span } of references) {
    if (!label || (links.at(-1)?.span.toUtf16 ?? 0) > span.fromUtf16) continue;

    links.push({ label, span });
  }

  return links;
}

function unwrapLinks(source: Snapshot, links: readonly InlineLink[]) {
  const { markdownLf, lineEndings } = source;

  const composed = replaceRanges(
    markdownLf,
    links.map(({ span, label }) => ({
      span,
      replace: () => markdownLf.slice(label.fromUtf16, label.toUtf16),
    })),
  );

  if (composed === undefined) throw new Error("Overlapping inline backlinks");

  let shift = 0;

  return links.map(({ span, label }): RangeEdit => {
    const length = label.toUtf16 - label.fromUtf16;
    const start = span.fromUtf16 + shift;

    const insertLf = serializeUnwrappedLabel({
      text: composed,
      span: range(start, start + length),
    });

    const first = markdownLf.slice(0, label.fromUtf16).split("\n").length - 1;
    shift += length - (span.toUtf16 - span.fromUtf16);

    return {
      ...span,
      insertLf,
      lineEndings: lineEndings.slice(first, first + insertLf.split("\n").length - 1),
    };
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
