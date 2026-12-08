import { ChangeSet, Text } from "@codemirror/state";
import type { RangeEdit } from "../../workspace/campaign-workspace";
import { detectNoteFormat } from "./note-protection";
import { preservesUnlinkedContent } from "./pfm-unlink-equivalence";
import {
  authoredLabel,
  labelEdit,
  labelFormatting,
  type AuthoredLabel,
} from "./pfm-unlink-formatting";
import { range, type SourceRange, walkPfmSource } from "./pfm-tree";

export type WrappedLabel = { span: SourceRange; label: SourceRange };

const inlineDelimiter = /[*_\x60~^]/g;
const blockPrefix = /^[\t ]*(?:>[\t ]*)*(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)?$/;
const blockMarker = /^(?:#{1,6}(?=[\t ]|$)|>|[-+*](?=[\t ]|$)|[-=]+[\t ]*$|:{3,}|~{3,}|\x60{3,})/;
const thematicBreak = /^(?:-(?:[\t ]*-){2,}|\*(?:[\t ]*\*){2,}|_(?:[\t ]*_){2,})[\t ]*$/;
const entity = /^&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i;

const whitespaceEntities = new Map([
  [" ", "&#32;"],
  ["\t", "&#9;"],
]);

function escaped({ value }: AuthoredLabel, index: number) {
  let start = index;

  while (value[start - 1] === "\\") start -= 1;

  return (index - start) % 2 !== 0;
}

function escapeAt(at: number) {
  return labelEdit(range(at, at), "\\");
}

function orderedEdits(changes: RangeEdit[]) {
  changes.sort((left, right) => left.fromUtf16 - right.fromUtf16 || left.toUtf16 - right.toUtf16);

  if (changes.every((change, index) => !index || changes[index - 1].toUtf16 <= change.fromUtf16))
    return changes;
}

function changeSource(source: Text, edits: readonly RangeEdit[]) {
  const changes = ChangeSet.of(
    edits.map(({ fromUtf16, toUtf16, insertLf }) => ({
      from: fromUtf16,
      to: toUtf16,
      insert: insertLf,
    })),
    source.length,
  );

  return { text: changes.apply(source).toString(), changes };
}

type ChangedSource = ReturnType<typeof changeSource>;

function lineEdges(source: string, at: number) {
  const start = at > 0 ? source.lastIndexOf("\n", at - 1) + 1 : 0;
  const next = source.indexOf("\n", at);

  return {
    prefix: source.slice(start, at),
    rest: source.slice(at, next === -1 ? source.length : next),
  };
}

function lineMarker(line: string) {
  const leading = line.match(/^[\t ]*/)?.[0].length ?? 0;
  const content = line.slice(leading);
  const numberedList = content.match(/^\d{1,9}(?=[.)](?:[\t ]|$))/);

  if (numberedList) return leading + numberedList[0].length;

  if (blockMarker.test(content) || thematicBreak.test(content)) return leading;
}

function needsIndentationProtection(prefix: string, line: string) {
  if (!line.trim()) return true;

  const extraIndent = prefix.match(/^[\t ]*$/)?.[0] ?? "";

  return /^(?: {4}| *\t)/.test(extraIndent + line);
}

function blockEdit({ text, changes }: ChangedSource, { label, value }: AuthoredLabel) {
  const at = label.fromUtf16;
  const { prefix, rest } = lineEdges(text, changes.mapPos(at));

  if (!blockPrefix.test(prefix)) return;

  if (/^[\t ]/.test(value) && needsIndentationProtection(prefix, rest))
    return labelEdit(range(at, at + 1), value.startsWith("\t") ? "&#9;" : "&#32;");

  const marker = lineMarker(rest);

  if (marker !== undefined && marker < value.length) return escapeAt(at + marker);
}

function literalDelimiterEdits(authored: AuthoredLabel) {
  const { label, value, syntax } = authored;
  const edits: RangeEdit[] = [];

  for (const { index } of value.matchAll(inlineDelimiter)) {
    if (!syntax.formatting.has(index) && !escaped(authored, index))
      edits.push(escapeAt(label.fromUtf16 + index));
  }

  return edits;
}

function contextEdits(projected: ChangedSource, authored: AuthoredLabel) {
  const edits = [...literalDelimiterEdits(authored), ...closingLabelEdits(projected, authored)];
  const block = blockEdit(projected, authored);

  if (block && !edits.some(({ fromUtf16 }) => fromUtf16 === block.fromUtf16)) edits.push(block);

  return edits;
}

function preventJoinedEntity(authored: AuthoredLabel, suffix: string) {
  const { label, value, syntax } = authored;
  const ampersand = value.lastIndexOf("&");

  if (ampersand < 0) return;

  if (syntax.formatting.has(ampersand) || escaped(authored, ampersand)) return;

  const remaining = value.slice(ampersand);

  if (!entity.test(remaining) && entity.test(remaining + suffix))
    return escapeAt(label.fromUtf16 + ampersand);
}

function preserveTrailingWhitespace({ label, value }: AuthoredLabel, suffix: string) {
  const white = whitespaceEntities.get(value.at(-1) ?? "");

  if (white && suffix.startsWith("\n"))
    return labelEdit(range(label.toUtf16 - 1, label.toUtf16), white);
}

function closingLabelEdits(projected: ChangedSource, authored: AuthoredLabel) {
  const after = projected.changes.mapPos(authored.label.toUtf16);
  const suffix = projected.text.slice(after, after + 64);

  const edit =
    preserveTrailingWhitespace(authored, suffix) ?? preventJoinedEntity(authored, suffix);

  return edit ? [edit] : [];
}

function mappedLiteralBrackets(candidate: ChangedSource, labels: readonly AuthoredLabel[]) {
  const literalBrackets = new Map<number, number>();

  for (const authored of labels) {
    const { label, value, syntax } = authored;

    for (const { index } of value.matchAll(/[![\]]/g)) {
      if (syntax.formatting.has(index) || escaped(authored, index)) continue;

      const at = label.fromUtf16 + index;
      literalBrackets.set(candidate.changes.mapPos(at, 1), at);
    }
  }

  return literalBrackets;
}

function escapePromotedLinks(candidate: ChangedSource, labels: readonly AuthoredLabel[]) {
  const literalBrackets = mappedLiteralBrackets(candidate, labels);

  if (!literalBrackets.size) return [];

  const escapes: RangeEdit[] = [];
  walkPfmSource(candidate.text, (kind, cursor) => {
    if (kind === "link" || kind === "image") {
      const at =
        literalBrackets.get(cursor.start) ??
        literalBrackets.get(cursor.value_start - 1) ??
        literalBrackets.get(cursor.value_end);

      if (at !== undefined) escapes.push(escapeAt(at));
    }

    return true;
  });

  return escapes;
}

export function unlinkLabelEdits(
  source: string,
  links: readonly WrappedLabel[],
): RangeEdit[] | undefined {
  const removals = orderedEdits(
    links.flatMap(({ span, label }) => [
      labelEdit(range(span.fromUtf16, label.fromUtf16)),
      labelEdit(range(label.toUtf16, span.toUtf16)),
    ]),
  );

  if (!removals?.length) return;

  const document = Text.of(source.split("\n"));
  // Every label sees its actual neighbors after all approved link wrappers are removed.
  const projected = changeSource(document, removals);
  const labels = links.map(({ span, label }) => authoredLabel(source, span, label));

  const marked = detectNoteFormat(source) === "marked-pfm";
  const seams = labelFormatting(projected, labels, marked);

  if (!seams) return;

  const localized = orderedEdits([
    ...removals,
    ...seams,
    ...labels.flatMap((label) => contextEdits(projected, label)),
  ]);

  if (!localized) return;

  const candidate = changeSource(document, localized);

  // Check literal brackets after contextual edits so they cannot acquire a destination.
  const edits = orderedEdits([...localized, ...escapePromotedLinks(candidate, labels)]);

  if (!edits) return;

  const proof = {
    before: source,
    after: changeSource(document, edits).text,
    links: links.map(({ span }, index) => ({ span, authored: labels[index] })),
    marked,
  };

  if (preservesUnlinkedContent(proof)) return edits;
}
