import type { Campaign, NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";
import { parsePfmSyntax } from "./pfm";
import {
  exposesBlockMarker,
  exposesEntity,
  exposesIndentedCode,
  joinInline,
  linkBlockEscapes,
  readInlineMarkup,
  serializeUnwrappedLabel,
} from "./pfm-link-label";
import { sourceReferences } from "./pfm-references";
import { range, type SourceRange } from "./pfm-tree";

type Scan = ReturnType<typeof sourceReferences>;

type InlineLink = { span: SourceRange; label: SourceRange };

function collectBacklinks(source: Snapshot, references: Scan["references"]) {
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

function composeLinks(markdownLf: string, maskedSource: string, links: readonly InlineLink[]) {
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let text = "";
  let masked = "";
  let offset = 0;

  function append(from: number, to: number) {
    if (from === to) return;

    starts.set(text.length, from);
    text += markdownLf.slice(from, to);
    masked += maskedSource.slice(from, to);
    ends.set(text.length, to);
  }

  const composed = links.map(({ span, label }) => {
    append(offset, span.fromUtf16);
    const start = text.length;
    append(label.fromUtf16, label.toUtf16);
    offset = span.toUtf16;

    return { span, label, position: range(start, text.length) };
  });

  append(offset, markdownLf.length);

  return { text, masked, composed, starts, ends };
}

type Composition = ReturnType<typeof composeLinks>;

function labelMarkup(scan: Scan, label: SourceRange) {
  const known = scan.labels.get(label.fromUtf16);

  if (known) return known;

  // CommonMark can recognize links with a destination on a separate container line.
  const text = scan.body.slice(label.fromUtf16, label.toUtf16);

  return readInlineMarkup(parsePfmSyntax("x " + text, []), label.fromUtf16 - 2);
}

function labelJoins(scan: Scan, composition: Composition, blockSeams: ReadonlySet<number>) {
  const labels = composition.composed.map(({ label }) => labelMarkup(scan, label));
  const delimiters = [...scan.markup, ...labels.flat()].filter(({ delimiter }) => delimiter);
  const opens = new Set(delimiters.map(({ span }) => span.fromUtf16));
  const closes = new Set(delimiters.map(({ span }) => span.toUtf16));

  const protectedPipes = new Set([
    ...scan.tablePipes,
    ...composition.composed.map(({ label }) => label.fromUtf16),
  ]);

  const processed = new Set<number>();

  function at(offset: number) {
    if (processed.has(offset)) return "";

    processed.add(offset);

    if (blockSeams.has(offset)) return "\u2060";

    const following = composition.starts.get(offset) ?? -1;
    const preceding = composition.ends.get(offset) ?? -1;
    const opening = opens.has(following);
    const closing = closes.has(preceding);

    return joinInline({
      text: composition.text,
      at: offset,
      closes: closing,
      opens: opening,
      escapeFollowingPipe: !opening && !protectedPipes.has(following),
      preservePrecedingPipe: !closing && !scan.tablePipes.has(preceding - 1),
    });
  }

  return { labels, at };
}

function blockProtection({ masked, composed }: Composition) {
  const escapes = new Set<number>();
  const separators = new Set<number>();

  for (const { position: span } of composed) {
    const placement = { text: masked, span };

    const exposed =
      exposesBlockMarker(placement) ?? exposesIndentedCode(placement) ?? exposesEntity(placement);

    if (exposed?.kind === "escape") escapes.add(exposed.at);

    if (exposed?.kind === "separate") separators.add(exposed.at);

    for (const at of linkBlockEscapes(placement)) escapes.add(at);
  }

  return { separators, escapes: [...escapes].sort((a, b) => a - b) };
}

function replacement(
  source: Snapshot,
  { span, label, position }: Composition["composed"][number],
  insertLf: string,
  escapes: readonly number[],
): RangeEdit {
  const end = position.toUtf16;
  const extend = Math.max(0, (escapes.at(-1) ?? end) - end);
  const first = source.markdownLf.slice(0, label.fromUtf16).split("\n").length - 1;

  return {
    ...span,
    toUtf16: span.toUtf16 + extend,
    insertLf,
    lineEndings: source.lineEndings.slice(first, first + insertLf.split("\n").length - 1),
  };
}

function unwrapLinks(source: Snapshot, links: readonly InlineLink[], scan: Scan) {
  if (!links.length) return [];

  const composition = composeLinks(source.markdownLf, scan.body, links);
  const { text, composed, starts } = composition;
  const { escapes, separators } = blockProtection(composition);
  const joins = labelJoins(scan, composition, separators);

  let cursor = 0;

  return composed.map((link, index) => {
    const { label, position } = link;
    const next = composed[index + 1]?.position.fromUtf16 ?? Infinity;
    const start = cursor;
    const end = position.toUtf16;
    const offset = label.fromUtf16 - position.fromUtf16;

    while ((escapes[cursor] ?? Infinity) < next) cursor += 1;

    const blockEscapes = escapes.slice(start, cursor);
    const last = blockEscapes.at(-1) ?? end;

    const formatted = serializeUnwrappedLabel(
      {
        text: text.slice(position.fromUtf16, end),
        span: label,
        markup: [...scan.concealed, ...joins.labels[index].flatMap(({ ranges }) => ranges)],
        beforeLink: scan.linkStarts.has(starts.get(end) ?? -1),
      },
      blockEscapes.flatMap((at) => (at <= end ? [at + offset] : [])),
    );

    const following = last > end ? text.slice(end, last) + "\\" : "";

    return replacement(
      source,
      link,
      joins.at(position.fromUtf16) + formatted + joins.at(end) + following,
      blockEscapes,
    );
  });
}

export function planInlineBacklinks(campaign: Campaign, target: NotePath, source: Snapshot) {
  const { path, markdownLf } = source;

  try {
    const scan = sourceReferences(markdownLf, { campaign, path }, target);
    const { links, occurrences, blocked } = collectBacklinks(source, scan.references);

    return { occurrences, blocked, changes: unwrapLinks(source, links, scan) };
  } catch {
    return undefined;
  }
}
