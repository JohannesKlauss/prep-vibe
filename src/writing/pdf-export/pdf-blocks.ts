import type { Cursor } from "@mdsvex/parse/cursor";
import type {
  Alignment,
  Content,
  ContentCanvas,
  ContentText,
  OrderedListElement,
  TableCell,
  UnorderedListElement,
} from "pdfmake/interfaces";
import * as v from "valibot";
import { suppressStatTitle } from "../../authoring/blocks/pfm-block-catalog";
import type { Directive, ReferenceBlock } from "../../authoring/pfm/pfm-tree";
import {
  authored,
  children,
  inline,
  inlineBlocks,
  inlineChildren,
  isInline,
  kind,
  paragraphs,
  sourceReader,
  text,
  textOnly,
  type Inline,
  type Layout,
  type Reading,
} from "./pdf-inline";
import { randomTable } from "./pdf-random-table";
import type { PdfSource } from "./pdf-sources";
import { card, dataTable, heading, insetWidth, muted, pdfText, rule, sansStyle } from "./pdf-style";

const headSizes = [24, 19, 16, 14, 12, 11] as const;
const tableAlignment = v.array(v.picklist(["none", "left", "center", "right"]));

function literal(value: string): ContentText {
  return {
    text: pdfText(value),
    font: "Code",
    fontSize: 9.5,
    lineHeight: 1.18,
    color: "#36414a",
    preserveLeadingSpaces: true,
    wordBreak: "break-all",
    margin: [0, 0, 0, 6],
  };
}

function mixed(nodes: Cursor[], reading: Reading, layout: Layout): Content[] {
  const content: Content[] = [];
  let runs: Inline[] = [];

  for (const node of nodes) {
    if (isInline(node)) {
      runs.push(...inline(node, reading, layout));
    } else {
      content.push(...paragraphs(runs, 2), ...block(node, reading, layout));
      runs = [];
    }
  }

  content.push(...paragraphs(runs, 2));

  return content;
}

function checkbox(checked: boolean): ContentCanvas {
  const square = {
    type: "rect" as const,
    x: 0.5,
    y: 1.8,
    w: 7,
    h: 7,
    lineWidth: 0.6,
    lineColor: muted,
  };

  const tick = {
    type: "polyline" as const,
    points: [
      { x: 2, y: 5.3 },
      { x: 3.4, y: 6.8 },
      { x: 6.5, y: 3.4 },
    ],
    lineWidth: 0.8,
    lineColor: "#2b5961",
  };

  return { canvas: checked ? [square, tick] : [square] };
}

function printList(node: Cursor, reading: Reading, layout: Layout): Content {
  const members: (OrderedListElement & UnorderedListElement)[] = children(node).map((child) => {
    const compact = { ...layout, width: Math.max(48, layout.width - 22) };
    const stack = mixed(children(child), reading, compact);
    const checked = child.meta()?.checked;

    if (v.is(v.boolean(), checked)) {
      return { listType: "none", columns: [{ ...checkbox(checked), width: 15 }, { stack }] };
    }

    return { stack };
  });

  const { ordered, start } = node.meta() ?? {};

  return ordered === true
    ? { ol: members, start: v.is(v.number(), start) ? start : 1, margin: [0, 2, 0, 6] }
    : { ul: members, margin: [0, 2, 0, 6] };
}

const minimumColumnWidth = 68;
const maximumRepeatedHeaderLength = 72;

function compactHeader(runs: readonly Inline[]) {
  let length = 0;

  for (const { text } of runs) {
    if (text === undefined || text.includes("\n")) return false;

    length += text.length;
  }

  return length <= maximumRepeatedHeaderLength;
}

function printableTable(
  rows: readonly (readonly Inline[])[][],
  alignments: readonly string[],
  columns: number,
) {
  const body: TableCell[][] = rows.map((row, rowIndex) =>
    row.map((runs, column): TableCell => {
      const align = alignments[column];
      const alignment: Alignment = align === "right" || align === "center" ? align : "left";

      return {
        stack: paragraphs(runs, 0),
        alignment,
        bold: rowIndex === 0,
        wordBreak: "break-all",
      };
    }),
  );

  const headerRows = rows[0].every(compactHeader) ? 1 : 0;

  return dataTable(
    body,
    Array.from({ length: columns }, () => "*"),
    headerRows,
  );
}

function printMarkdownTable(node: Cursor, reading: Reading, layout: Layout): Content[] {
  const cells = children(node).map(children);
  const columns = cells[0]?.length ?? 0;

  if (!columns) return [literal(authored(node, reading))];

  const rawAlignments = node.meta()?.alignments;
  const alignments = v.is(tableAlignment, rawAlignments) ? rawAlignments : [];
  const limit = Math.max(1, Math.floor(layout.width / minimumColumnWidth));
  const groups: Content[] = [];

  for (let first = 0; first < columns; first += limit) {
    const count = Math.min(limit, columns - first);
    const cellLayout = { ...layout, width: Math.max(22, layout.width / count - 10) };

    const group = cells.map((row) =>
      Array.from({ length: count }, (_, column) => {
        const cell = row[first + column];

        return cell ? inlineChildren(cell, reading, cellLayout) : [];
      }),
    );

    groups.push(printableTable(group, alignments.slice(first, first + count), count));
  }

  return groups;
}

function structuredRows(
  node: Cursor,
  value: ReferenceBlock,
  reading: Reading,
  layout: Layout,
): Content[] {
  const body = children(node);
  const reference = value.reference;

  if (reference.kind !== "fields") return mixed(body, reading, layout);

  const list = body.find(
    (child) => child.start === reference.list.fromUtf16 && kind(child) === "list",
  );

  if (!list) return mixed(body, reading, layout);

  const keyWidth = Math.min(115, layout.width * 0.35);
  const items = children(list);

  const cells: TableCell[][] = reference.rows.map((row, index) => {
    const container = items[index];
    const nodes = children(container);

    const inlineNodes =
      nodes.length === 1 && kind(nodes[0]) === "paragraph" ? children(nodes[0]) : nodes;

    const labels = reading.document.markdownLf.slice(row.label.fromUtf16, row.label.toUtf16);
    const valueLayout = { ...layout, width: Math.max(28, layout.width - keyWidth - 10) };

    const values = inlineNodes.flatMap((child) =>
      child.end <= row.value.fromUtf16 ? [] : inline(child, reading, valueLayout),
    );

    return [
      { text: pdfText(labels), bold: true, color: muted, wordBreak: "break-all" },
      { stack: paragraphs(values, 0), wordBreak: "break-all" },
    ];
  });

  return [
    { layout: "noBorders", table: { widths: [keyWidth, "*"], body: cells } },
    ...mixed(
      body.filter((child) => child.start >= reference.list.toUtf16),
      reading,
      layout,
    ),
  ];
}

function printInset(node: Cursor, reading: Reading, layout: Layout): Content[] {
  const resource = reading.markup.resources.get(node.index);

  if (resource?.kind !== "inset") return [literal(authored(node, reading))];

  const inset = resource.value;

  const body: Content[] =
    "document" in inset.body
      ? printPdfSource(inset.body, { ...layout, width: insetWidth(layout.width) })
      : inset.body.map((line) => ({ text: pdfText(line), margin: [0, 0, 0, 4] }));

  if (inset.caption) {
    body.unshift({
      text: pdfText(inset.caption),
      ...sansStyle,
      color: muted,
      margin: [0, 0, 0, 4],
    });
  }

  return [card("embed", pdfText(inset.title), body, layout.width)];
}

type RichDirective = Extract<
  Directive,
  { kind: "read-aloud" | "stat-sheet" | "info-box" | "callout" | "timeline" }
>;

function cardTitle(node: Cursor, value: RichDirective, reading: Reading, layout: Layout) {
  if (suppressStatTitle(value, reading.document.context.title)) return text("Stat sheet");

  const label = children(node).find((child) => kind(child) === "directive_label");

  return label ? textOnly(inlineChildren(label, reading, layout)) : text(value.label);
}

function printCard(node: Cursor, value: RichDirective, reading: Reading, layout: Layout): Content {
  const section = { ...layout, width: insetWidth(layout.width) };
  const title = cardTitle(node, value, reading, section);
  const cardKind = value.kind === "callout" && value.tone === "warning" ? "warning" : value.kind;

  const body =
    "reference" in value
      ? structuredRows(node, value, reading, section)
      : mixed(children(node), reading, section);

  return card(cardKind, title, body, layout.width);
}

function printDirective(
  node: Cursor,
  value: Directive,
  reading: Reading,
  layout: Layout,
): Content[] {
  switch (value.kind) {
    case "random-table":
      return value.state === "complete"
        ? randomTable(value.table, layout.width)
        : [literal(authored(node, reading))];
    case "note-embed":
    case "npc-stat-block":
      return printInset(node, reading, layout);
    default:
      return [printCard(node, value, reading, layout)];
  }
}

function printQuote(node: Cursor, reading: Reading, layout: Layout): Content {
  return {
    stack: mixed(children(node), reading, { ...layout, width: Math.max(48, layout.width - 22) }),
    margin: [17, 1, 0, 5],
    italics: true,
    color: muted,
  };
}

type BlockRenderer = (node: Cursor, reading: Reading, layout: Layout) => Content[];

const markdownBlocks = new Map<string, BlockRenderer>([
  ["paragraph", (node, reading, layout) => paragraphs(inlineChildren(node, reading, layout))],
  [
    "heading",
    (node, reading, layout) =>
      inlineBlocks(inlineChildren(node, reading, layout), (text) =>
        heading(text, headSizes[node.extra - 1] ?? 12),
      ),
  ],
  ["list", (node, reading, layout) => [printList(node, reading, layout)]],
  ["table", printMarkdownTable],
  ["block_quote", (node, reading, layout) => [printQuote(node, reading, layout)]],
  ["thematic_break", (_node, _reading, layout) => [rule(layout.width)]],
  ["code_fence", (node) => [literal(node.text())]],
  ["code_indented", (node) => [literal(node.text())]],
]);

const concealedRegions = new Set(["comment", "definition", "label"]);

function block(node: Cursor, reading: Reading, layout: Layout): Content[] {
  const region = reading.markup.content.regions.get(node.index);

  if (region) {
    if ("block" in region) return printDirective(node, region.block.value, reading, layout);

    if (region.kind === "literal") return [literal(authored(node, reading))];

    if (concealedRegions.has(region.kind)) return [];
  }

  const render = markdownBlocks.get(kind(node));

  return render ? render(node, reading, layout) : mixed(children(node), reading, layout);
}

export function printPdfSource(source: PdfSource, layout: Layout): Content[] {
  if (source.body.kind === "literal") return [literal(source.body.text)];

  const reading = sourceReader(source.document, source.body);

  return mixed(children(source.body.content.tree), reading, layout);
}
