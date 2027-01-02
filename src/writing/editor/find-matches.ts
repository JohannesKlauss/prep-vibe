import { Option } from "byenull";
import type { PfmDocument, PfmProjection, SourceRange } from "../../authoring/pfm/pfm";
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

function hiddenMarkers(projection: PfmProjection) {
  return projection.blocks.map((block) =>
    block.kind === "heading"
      ? range(block.range.fromUtf16, block.content.fromUtf16)
      : (block.task?.range ?? block.marker),
  );
}

function hiddenRanges(projection: PfmProjection) {
  const hidden = [
    ...projection.protected,
    ...projection.definitions,
    ...projection.escapes,
    ...hiddenMarkers(projection),
  ];

  for (const { range: span, content } of projection.inline) {
    hidden.push(range(span.fromUtf16, content.fromUtf16), range(content.toUtf16, span.toUtf16));
  }

  for (const { value, range: span, opening, title, closing } of projection.directives) {
    if (value.kind === "random-table") {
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

export function selectedQuery({ markdownLf, projection }: PfmDocument, selection: SourceRange) {
  const { fromUtf16, toUtf16 } = selection;

  if (fromUtf16 === toUtf16) return "";

  let start = fromUtf16;
  let text = "";

  for (const hidden of hiddenRanges(projection)) {
    if (hidden.fromUtf16 >= toUtf16) break;

    if (hidden.toUtf16 <= start) continue;

    text += markdownLf.slice(start, hidden.fromUtf16);
    start = hidden.toUtf16;
  }

  return (text + markdownLf.slice(start, toUtf16)).replaceAll("\n", "");
}

function widgetMatches(
  { fields, position }: { fields: string[]; position: number | "title" },
  matchText: MatchText,
): NoteMatch[] {
  return fields.flatMap((text, field) =>
    matchText(text).map((match) => ({ kind: "widget", position, field, ...match })),
  );
}

function sourceMatches({ markdownLf, projection }: PfmDocument, matchText: MatchText) {
  const matches: NoteMatch[] = [];
  const hidden = hiddenRanges(projection);
  let index = 0;

  for (const match of matchText(markdownLf)) {
    while (hidden[index]?.toUtf16 <= match.fromUtf16) index++;

    if (hidden[index]?.fromUtf16 < match.toUtf16) continue;

    matches.push({ kind: "source", ...match });
  }

  return matches;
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
