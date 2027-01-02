import { Option } from "byenull";
import type { ListItem, PfmDocument, PfmProjection, SourceRange } from "../../authoring/pfm/pfm";
import { range } from "../../authoring/pfm/pfm-tree";

export type NoteMatch =
  | ({ kind: "source" } & SourceRange)
  | ({ kind: "widget"; position: number | "title"; field: number } & SourceRange);

export function literalQuery(query: string) {
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const expression = new RegExp(pattern, "giu");

  return (text: string) =>
    query
      ? Array.from(text.matchAll(expression), ({ index, 0: match }) =>
          range(index, index + match.length),
        )
      : [];
}

type MatchText = ReturnType<typeof literalQuery>;

export function moveMatch(
  { index, matches }: { index: number; matches: readonly NoteMatch[] },
  direction: 1 | -1,
) {
  const count = matches.length;

  return count ? (index + direction + count) % count : 0;
}

function listPrefix(source: string, { marker, task }: ListItem) {
  if (!task) return marker;

  const end = task.range.toUtf16;
  const gap = /^[ \t]*/.exec(source.slice(end))?.[0] ?? "";

  return range(marker.fromUtf16, end + gap.length);
}

function hiddenMarkers({ markdownLf, projection }: PfmDocument) {
  return projection.blocks.map((block) =>
    block.kind === "heading"
      ? range(block.range.fromUtf16, block.content.fromUtf16)
      : listPrefix(markdownLf, block),
  );
}

function hiddenRanges(document: PfmDocument) {
  const { projection } = document;

  const hidden = [
    ...projection.protected,
    ...projection.definitions,
    ...projection.escapes,
    ...hiddenMarkers(document),
  ];

  for (const { range: span, content } of projection.inline) {
    hidden.push(range(span.fromUtf16, content.fromUtf16), range(content.toUtf16, span.toUtf16));
  }

  for (const { value, range: span, opening, title, closing } of projection.directives) {
    if (value.kind === "random-table" || value.kind === "note-embed") {
      hidden.push(span);
    } else {
      hidden.push(range(opening.fromUtf16, title.fromUtf16), range(title.toUtf16, opening.toUtf16));

      if (Option.isSome(closing)) hidden.push(closing.value);
    }
  }

  return hidden
    .filter((span) => span.fromUtf16 < span.toUtf16)
    .sort((a, b) => a.fromUtf16 - b.fromUtf16);
}

type VisibleRun = { sourceStart: number; textStart: number };

function visibleText(document: PfmDocument, selection = range(0, document.markdownLf.length)) {
  const runs: VisibleRun[] = [];
  let start = selection.fromUtf16;
  let text = "";

  function append(end: number) {
    if (end <= start) return;

    runs.push({ sourceStart: start, textStart: text.length });
    text += document.markdownLf.slice(start, end);
  }

  for (const hidden of hiddenRanges(document)) {
    if (hidden.fromUtf16 >= selection.toUtf16) break;

    append(hidden.fromUtf16);
    start = Math.max(start, hidden.toUtf16);
  }

  append(selection.toUtf16);

  return { text, runs };
}

export function selectedQuery(document: PfmDocument, selection: SourceRange) {
  if (selection.fromUtf16 === selection.toUtf16) return "";

  return visibleText(document, selection).text.replaceAll("\n", "");
}

function widgetMatches(
  { fields, position }: { fields: string[]; position: number | "title" },
  matchText: MatchText,
): NoteMatch[] {
  return fields.flatMap((text, field) =>
    matchText(text).map((match) => ({ kind: "widget", position, field, ...match })),
  );
}

function sourceMatches(document: PfmDocument, matchText: MatchText): NoteMatch[] {
  const { text, runs } = visibleText(document);
  let index = 0;

  function sourceOffset(offset: number) {
    while (runs[index + 1]?.textStart <= offset) index++;

    const { sourceStart, textStart } = runs[index];

    return sourceStart + offset - textStart;
  }

  return matchText(text).map(({ fromUtf16, toUtf16 }) => ({
    kind: "source",
    fromUtf16: sourceOffset(fromUtf16),
    toUtf16: sourceOffset(toUtf16 - 1) + 1,
  }));
}

function tableMatches(projection: PfmProjection, matchText: MatchText) {
  const matches: NoteMatch[] = [];

  for (const { range: span, value } of projection.directives) {
    if (value.kind !== "random-table" || value.state !== "complete") continue;

    const { name, outcomes } = value.table;
    const fields = [name, ...outcomes.map(({ text }) => text)];
    matches.push(...widgetMatches({ fields, position: span.fromUtf16 }, matchText));
  }

  return matches;
}

export function matchPosition(match: NoteMatch) {
  if (match.kind === "source") return match.fromUtf16;

  return match.position === "title" ? 0 : match.position;
}

export function findMatches(document: PfmDocument, query: string) {
  if (!query) return [];

  const matchText = literalQuery(query);

  const matches = [
    ...widgetMatches({ fields: [document.context.title ?? ""], position: "title" }, matchText),
    ...sourceMatches(document, matchText),
    ...tableMatches(document.projection, matchText),
  ];

  return matches.sort((a, b) => matchPosition(a) - matchPosition(b));
}
