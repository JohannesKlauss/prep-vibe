import { reader_text, SourceTextSource } from "@mdsvex/parse";
import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { PfmContent, PfmRegion } from "./pfm-content-regions";
import type { PfmLink } from "./pfm-references";
import { walk, type SourceRange } from "./pfm-tree";

type Syntax =
  | { text: string }
  | {
      tag: string;
      extra: number;
      attributes: ReturnType<Cursor["meta"]>;
      children: Syntax[];
      layout?: "empty" | "fields" | "markdown";
    };

function appendText(output: Syntax[], text: string) {
  const preceding = output.at(-1);

  if (preceding && "text" in preceding) preceding.text += text;
  else if (text) output.push({ text });
}

const fenceOffsets = v.object({ info_start: v.number(), info_end: v.number() });

function semanticAttributes(cursor: Cursor, kind: string) {
  const metadata = cursor.meta();

  if (!metadata || kind === "html") return;

  const { info_start, info_end, "data-marker": taskOffset, ...attributes } = metadata;
  const offsets = v.safeParse(fenceOffsets, { info_start, info_end });

  const info = offsets.success
    ? cursor.source.slice(offsets.output.info_start, offsets.output.info_end)
    : undefined;

  return {
    ...attributes,
    info: attributes.info ?? info,
    "data-marker": v.is(v.number(), taskOffset) ? true : taskOffset,
  };
}

type Meaning = {
  source: string;
  content: PfmContent;
  unlinked: ReadonlySet<PfmLink>;
  omitted: ReadonlySet<number>;
  textSource: SourceTextSource;
};

function syntaxChildren(tree: Cursor, meaning: Meaning, output: Syntax[]) {
  walk(tree, (kind, cursor) => {
    appendNode(cursor, kind, meaning, output);

    return false;
  });
}

const rawContent = new Set(["literal", "component", "comment", "label", "field-label"]);
const ignoredSyntaxKinds = new Set(["definition", "line_break"]);

function bodyOf(cursor: Cursor, meaning: Meaning, authored: boolean) {
  const children: Syntax[] = [];

  if (authored) {
    appendText(children, meaning.source.slice(cursor.start, cursor.end));
  } else {
    syntaxChildren(cursor, meaning, children);

    if (!children.length) appendText(children, cursor.text());
  }

  return children;
}

function appendNode(cursor: Cursor, kind: string, meaning: Meaning, output: Syntax[]) {
  const region = meaning.content.regions.get(cursor.index);

  if (ignoredSyntaxKinds.has(kind) || meaning.omitted.has(cursor.index)) return;

  if (kind === "text") {
    appendText(output, reader_text(cursor.buffer, meaning.textSource, cursor.index, undefined));

    return;
  }

  if (region?.kind === "link" && meaning.unlinked.has(region)) {
    syntaxChildren(cursor, meaning, output);

    return;
  }

  appendContainer(cursor, kind, meaning, output);
}

function referenceLayout(region: PfmRegion | undefined) {
  if (region?.kind === "directive" && "reference" in region.block.value) {
    return region.block.value.reference.kind;
  }
}

const leadingBlockSpace = new Set(["paragraph", "heading", "list_item"]);

function trimTextEdge(children: Syntax[], index: number, whitespace: RegExp) {
  const edge = children.at(index);

  if (edge && "text" in edge) {
    edge.text = edge.text.replace(whitespace, "");

    if (!edge.text) children.splice(index, 1);
  }
}

function softBreak(node: Syntax | undefined) {
  return node && "tag" in node && node.tag === "soft_break";
}

function paragraphsAroundEmbeds(cursor: Cursor, kind: string, meaning: Meaning) {
  if (kind !== "paragraph" || !meaning.omitted.size) return;

  let children: Syntax[] = [];
  const parts: Syntax[][] = [children];

  walk(cursor, (kind, child) => {
    if (meaning.omitted.has(child.index)) {
      children = [];
      parts.push(children);
    } else {
      appendNode(child, kind, meaning, children);
    }

    return false;
  });

  if (parts.length === 1) return;

  return parts.flatMap((part): Syntax[] => {
    const body = part.slice(
      Number(!!softBreak(part[0])),
      part.length - Number(!!softBreak(part.at(-1))),
    );

    trimTextEdge(body, 0, /^[ \t]+/);

    return body.length
      ? [{ tag: "paragraph", extra: cursor.extra, attributes: undefined, children: body }]
      : [];
  });
}

function appendContainer(cursor: Cursor, kind: string, meaning: Meaning, output: Syntax[]) {
  // The parser places line-backed HTML components inside paragraphs even though PFM displays them as blocks.
  const paragraphs = paragraphsAroundEmbeds(cursor, kind, meaning);

  if (paragraphs) {
    output.push(...paragraphs);

    return;
  }

  const region = meaning.content.regions.get(cursor.index);
  const authored = rawContent.has(region?.kind ?? "");
  const children = bodyOf(cursor, meaning, authored);

  if (leadingBlockSpace.has(kind)) trimTextEdge(children, 0, /^[ \t]+/);

  if (kind === "heading") trimTextEdge(children, -1, /[ \t]+$/);

  if (kind === "paragraph" && !children.length) return;

  const attributes = authored ? undefined : semanticAttributes(cursor, kind);

  output.push({
    tag: kind,
    extra: cursor.extra,
    attributes,
    children,
    layout: referenceLayout(region),
  });
}

function embedNodes(content: PfmContent, embeds: readonly SourceRange[]) {
  const removed = new Set(embeds);
  const nodes = new Set<number>();

  if (removed.size) {
    for (const [index, region] of content.regions) {
      if (region.kind === "component" && removed.has(region.block.range)) nodes.add(index);
    }
  }

  return nodes;
}

export function meaningOf(
  source: string,
  content: PfmContent,
  { links = [], embeds = [] }: { links?: readonly PfmLink[]; embeds?: readonly SourceRange[] } = {},
) {
  const nodes: Syntax[] = [];
  const textSource = new SourceTextSource(content.tree.source);
  syntaxChildren(
    content.tree,
    { source, content, textSource, unlinked: new Set(links), omitted: embedNodes(content, embeds) },
    nodes,
  );

  return JSON.stringify(nodes);
}
