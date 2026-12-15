import type { Content, Size, TableCell } from "pdfmake/interfaces";
import {
  randomTableLayouts,
  type RandomTable,
  type RandomTableOutcome,
} from "../../authoring/random-tables/random-table";
import { dataTable, heading, muted, pdfText, sansStyle } from "./pdf-style";

const minimumGroupWidth = 112;
const rollColumnWidth = 31;
const captionLimit = 92;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function outcomeGroups(table: RandomTable, width: number) {
  const maximum = Math.max(1, Math.floor(width / minimumGroupWidth));

  const columns =
    randomTableLayouts(table.die).findLast(
      ({ columns }) => columns <= maximum && columns <= table.columns,
    )?.columns ?? 1;

  const rows = Math.ceil(table.outcomes.length / columns);

  return Array.from({ length: columns }, (_, column) =>
    table.outcomes.slice(column * rows, (column + 1) * rows),
  );
}

function cutOutcome(text: string, limit: number) {
  const fragments: string[] = [];
  const whitespace = /\s/u;
  let start = 0;
  let count = 0;
  let lastSpace = 0;
  let sinceSpace = 0;

  for (const { index, segment } of graphemes.segment(text)) {
    if (count === limit) {
      const end = lastSpace > start ? lastSpace : index;
      fragments.push(text.slice(start, end).trim());
      count = lastSpace > start ? sinceSpace : 0;
      start = end;
    }

    count++;
    sinceSpace++;

    if (whitespace.test(segment)) {
      lastSpace = index + segment.length;
      sinceSpace = 0;
    }
  }

  if (start < text.length) fragments.push(text.slice(start).trim());

  return fragments;
}

function outcomeCells(outcome: RandomTableOutcome, width: number): TableCell[][] {
  const limit = Math.max(30, Math.floor((width - rollColumnWidth - 16) / 5) * 5);

  return cutOutcome(outcome.text, limit).map((text, index) => [
    {
      text: index === 0 ? String(outcome.roll) : `${outcome.roll}\ncont.`,
      ...sansStyle,
      fontSize: 9.5,
      color: muted,
      wordBreak: "break-all",
    },
    { text: pdfText(text), fontSize: 10.5, wordBreak: "break-all" },
  ]);
}

function groupRows(groups: readonly RandomTableOutcome[][], width: number) {
  const body: TableCell[][] = [];
  const widest = width / groups.length;

  for (let row = 0; row < groups[0].length; row++) {
    const cells = groups.map((group) => (group[row] ? outcomeCells(group[row], widest) : []));
    const count = Math.max(...cells.map((parts) => parts.length));

    for (let part = 0; part < count; part++) {
      body.push(cells.flatMap((rows) => rows[part] ?? ["", ""]));
    }
  }

  return body;
}

export function randomTable(table: RandomTable, width: number): Content[] {
  const groups = outcomeGroups(table, width);
  const widths: Size[] = groups.flatMap((): Size[] => [rollColumnWidth, "*"]);
  const caption = Array.from(graphemes.segment(table.name));
  const shortened = caption[captionLimit]?.index;
  const repeatedTitle = shortened === undefined ? table.name : `${table.name.slice(0, shortened)}…`;

  const headers: TableCell[][] = [
    [
      {
        text: pdfText(repeatedTitle),
        colSpan: widths.length,
        ...sansStyle,
        bold: true,
        wordBreak: "break-all",
      },
      ...widths.slice(1).map(() => ({})),
    ],
    groups.flatMap(() => [
      { text: `d${table.die}`, ...sansStyle, color: muted, fontSize: 9.5, bold: true },
      { text: "Outcome", ...sansStyle, color: muted, fontSize: 9.5, bold: true },
    ]),
  ];

  const rendered = dataTable([...headers, ...groupRows(groups, width)], widths, headers.length);
  rendered.table.dontBreakRows = true;

  return shortened === undefined ? [rendered] : [heading(pdfText(table.name), 12), rendered];
}
