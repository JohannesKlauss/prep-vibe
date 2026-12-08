import type { Campaign, NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";
import { maskConcealedSource } from "./pfm";
import { linkBlockEscapes, serializeUnwrappedLabel, type LabelPlacement } from "./pfm-link-label";
import { sourceReferences } from "./pfm-references";
import { protectPfm } from "./pfm-protection";
import { range, type SourceRange } from "./pfm-tree";

type InlineLink = { span: SourceRange; label: SourceRange };

type ComposedLink = InlineLink & { position: SourceRange };

type LabelContext = { source: Snapshot; text: string; separated: Set<number> };

function collectBacklinks(source: Snapshot, references: ReturnType<typeof sourceReferences>) {
  const links: InlineLink[] = [];
  const occurrences: ReferenceOccurrence[] = [];
  let blocked = false;

  for (const { kind, label, span } of references) {
    occurrences.push({
      source: source.path,
      kind,
      excerpt: source.markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
    });

    if (label && (links.at(-1)?.span.toUtf16 ?? 0) <= span.fromUtf16) links.push({ label, span });
    else blocked = true;
  }

  return { links, occurrences, blocked };
}

function composeLinks(markdownLf: string, links: readonly InlineLink[]) {
  let text = "";
  let offset = 0;

  const composed = links.map(({ span, label }): ComposedLink => {
    text += markdownLf.slice(offset, span.fromUtf16);
    const start = text.length;
    text += markdownLf.slice(label.fromUtf16, label.toUtf16);
    offset = span.toUtf16;

    return { span, label, position: range(start, text.length) };
  });

  return { text: text + markdownLf.slice(offset), composed };
}

function replacement(
  { source, text, separated }: LabelContext,
  { span, label, position }: ComposedLink,
  escapes: readonly number[],
): RangeEdit {
  const placement: LabelPlacement = { text, span: position };
  const labelEnd = position.toUtf16;
  const lastMarker = escapes.at(-1) ?? labelEnd;
  const following = lastMarker > labelEnd ? text.slice(labelEnd, lastMarker) + "\\" : "";

  const insertLf =
    serializeUnwrappedLabel(
      placement,
      escapes.filter((offset) => offset <= labelEnd),
      separated,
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
  if (!links.length) return [];

  const { text, composed } = composeLinks(source.markdownLf, links);
  const masked = maskConcealedSource(text, protectPfm(text).ranges);

  const escapes = [
    ...new Set(
      composed.flatMap(({ position }) => linkBlockEscapes({ text: masked, span: position })),
    ),
  ].sort((a, b) => a - b);

  let cursor = 0;
  const context = { source, text, separated: new Set<number>() };

  return composed.map((link, index) => {
    const next = composed[index + 1]?.position.fromUtf16 ?? Infinity;
    const start = cursor;

    while ((escapes[cursor] ?? Infinity) < next) cursor += 1;

    return replacement(context, link, escapes.slice(start, cursor));
  });
}

export function planInlineBacklinks(campaign: Campaign, target: NotePath, source: Snapshot) {
  const { path, markdownLf } = source;

  try {
    const references = sourceReferences(markdownLf, { campaign, path }, target);
    const { links, occurrences, blocked } = collectBacklinks(source, references);

    return { occurrences, blocked, changes: unwrapLinks(source, links) };
  } catch {
    return undefined;
  }
}
