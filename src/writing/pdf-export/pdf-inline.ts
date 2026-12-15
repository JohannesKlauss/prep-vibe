import { reader_text, SourceTextSource } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import type { Content, ContentImage } from "pdfmake/interfaces";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { PdfMarkup, PdfSource } from "./pdf-sources";
import { linkInk, pdfText, type PdfText } from "./pdf-style";

export type Inline = PdfText | ContentImage;

export type PdfTitleDestination = Readonly<{ id: string; page: number }>;

export type Layout = {
  width: number;
  destinations: ReadonlyMap<NotePath, PdfTitleDestination>;
};

export type Reading = {
  document: PdfSource["document"];
  markup: PdfMarkup;
  textSource: SourceTextSource;
};

type InlineRenderer = (node: Cursor, reading: Reading, layout: Layout) => Inline[];

export function kind(node: Cursor) {
  return kind_to_string(node.kind);
}

export function children(node: Cursor) {
  return node.children().map((index) => {
    const child = new Cursor(node.buffer, node.source);
    child.move_to(index);

    return child;
  });
}

export function authored(node: Cursor, reading: Reading) {
  return reading.document.markdownLf.slice(node.start, node.end);
}

export function text(value: string) {
  return pdfText(value, { wordBreak: /[^\s]{24}/u.test(value) ? "break-all" : undefined });
}

function styled(runs: readonly Inline[], style: Omit<PdfText, "text">): Inline[] {
  return runs.map((part) => (part.text === undefined ? part : { ...part, ...style }));
}

export function textOnly(runs: readonly Inline[]): PdfText[] {
  return runs.flatMap((part) => (part.text === undefined ? [] : [part]));
}

export function inlineChildren(node: Cursor, reading: Reading, layout: Layout): Inline[] {
  return children(node).flatMap((child) => inline(child, reading, layout));
}

function link(node: Cursor, reading: Reading, layout: Layout): Inline[] {
  const region = reading.markup.content.regions.get(node.index);
  const label = inlineChildren(node, reading, layout);
  const runs = label.length ? label : text(node.text());

  if (region?.kind !== "link" || region.target.kind !== "campaign-note") return runs;

  const target = layout.destinations.get(region.target.path);

  if (!target) return runs;

  const destination = { linkToDestination: target.id };

  return [
    ...styled(runs, { color: linkInk, decoration: "underline" }).map((run) => ({
      ...run,
      ...destination,
    })),
    {
      text: ` (p. ${target.page})`,
      ...destination,
      color: linkInk,
      noWrap: true,
    },
  ];
}

function coincidentEmphasis(node: Cursor) {
  const nested = children(node);

  if (nested.length !== 1) return;

  const [child] = nested;

  return kind(child) === "strong_emphasis" &&
    child.start === node.value_start &&
    child.end === node.value_end &&
    child.source[child.start] === node.source[node.start]
    ? child
    : undefined;
}

function emphasis(node: Cursor, reading: Reading, layout: Layout) {
  let innermost = node;
  let markers = node.value_start - node.start;

  for (let child = coincidentEmphasis(node); child; child = coincidentEmphasis(child)) {
    markers += child.value_start - child.start;
    innermost = child;
  }

  const runs = inlineChildren(innermost, reading, layout);

  if (markers < 2) return styled(runs, { italics: true });

  if (markers % 2 === 1) return styled(runs, { bold: true, italics: true });

  return styled(runs, { bold: true });
}

function image(node: Cursor, group: Reading, layout: Layout, alt: string): Inline[] {
  const resource = group.markup.resources.get(node.index);

  return resource?.kind === "image"
    ? [{ image: resource.url, fit: [layout.width, 470], alignment: "center", margin: [0, 5, 0, 7] }]
    : text(alt);
}

const inlineRenderers = new Map<string, InlineRenderer>([
  [
    "text",
    (node, reading) => text(reader_text(node.buffer, reading.textSource, node.index, undefined)),
  ],
  [
    "soft_break",
    (node) => text(node.source.slice(node.start - 2, node.start) === "  " ? "\n" : " "),
  ],
  ["hard_break", () => text("\n")],
  ["code_span", (node) => pdfText(node.text(), { font: "Code", wordBreak: "break-all" })],
  ["strong_emphasis", emphasis],
  ["emphasis", emphasis],
  ["link", link],
  [
    "strikethrough",
    (node, reading, layout) =>
      styled(inlineChildren(node, reading, layout), { decoration: "lineThrough" }),
  ],
  [
    "superscript",
    (node, reading, layout) => styled(inlineChildren(node, reading, layout), { sup: true }),
  ],
  [
    "subscript",
    (node, reading, layout) => styled(inlineChildren(node, reading, layout), { sub: true }),
  ],
]);

export function isInline(node: Cursor) {
  const name = kind(node);

  return name === "image" || inlineRenderers.has(name);
}

export function inline(node: Cursor, reading: Reading, layout: Layout): Inline[] {
  const region = reading.markup.content.regions.get(node.index);

  switch (region?.kind) {
    case "literal":
      return text(authored(node, reading));
    case "field-label":
      return text(
        reading.document.markdownLf.slice(region.content.fromUtf16, region.content.toUtf16),
      );
    case "image":
      return image(node, reading, layout, region.alt);
    default: {
      const render = inlineRenderers.get(kind(node)) ?? inlineChildren;

      return render(node, reading, layout);
    }
  }
}

export function inlineBlocks(runs: readonly Inline[], textBlock: (text: PdfText[]) => Content) {
  const content: Content[] = [];
  let segment: PdfText[] = [];

  function flush() {
    if (segment.some(({ text }) => text.trim())) {
      content.push(textBlock(segment));
    }

    segment = [];
  }

  for (const run of runs) {
    if (run.text === undefined) {
      flush();
      content.push(run);
    } else {
      segment.push(run);
    }
  }

  flush();

  return content;
}

export function paragraphs(runs: readonly Inline[], spacing = 6) {
  return inlineBlocks(runs, (text) => ({ text, margin: [0, 0, 0, spacing] }));
}

export function sourceReader(document: PdfSource["document"], markup: PdfMarkup): Reading {
  return { document, markup, textSource: new SourceTextSource(markup.content.tree.source) };
}
