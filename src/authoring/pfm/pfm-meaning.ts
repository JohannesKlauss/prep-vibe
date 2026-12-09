import { reader_text, SourceTextSource } from "@mdsvex/parse";
import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import { collectBlockTargets, type BlockAnchor } from "../blocks/pfm-blocks";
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
      component?: true;
      layout?: "empty" | "fields" | "markdown";
      anchor?: BlockAnchor;
      ignoreSoftBreaks?: boolean;
    };

export type PfmMeaning = readonly Syntax[];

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
  anchors: ReadonlyMap<number, BlockAnchor>;
  tightList: boolean;
  textSource: SourceTextSource;
};

function syntaxChildren(tree: Cursor, meaning: Meaning, output: Syntax[]) {
  walk(tree, (kind, cursor, parent) => {
    const childMeaning =
      parent.kind === "list" ? { ...meaning, tightList: parent.tightList } : meaning;

    appendNode(cursor, kind, childMeaning, output);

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

function regionMeaning(region: PfmRegion | undefined) {
  if (!region) return {};

  if (region.kind === "component") return { component: true as const };

  if (region.kind === "directive" && "reference" in region.block.value) {
    return { layout: region.block.value.reference.kind };
  }

  return {};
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

const wrapInlineBlocks = new Set(["paragraph", "list_item"]);

function stripEmbedLineBreaks(part: Syntax[]) {
  trimTextEdge(part, 0, /^[ \t]+/);

  if (softBreak(part[0])) part.shift();

  if (softBreak(part.at(-1))) part.pop();

  trimTextEdge(part, 0, /^[ \t]+/);

  return part;
}

function partsAroundEmbeds(cursor: Cursor, kind: string, meaning: Meaning) {
  if (!wrapInlineBlocks.has(kind) || !meaning.omitted.size) return;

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

  return parts.flatMap((part) => {
    const remaining = stripEmbedLineBreaks(part);

    return remaining.length ? [remaining] : [];
  });
}

function matchesNode(actual: Syntax | undefined, expected: Syntax) {
  if (!actual) return false;

  if ("tag" in actual && "tag" in expected) {
    const { children: actualChildren, ...actualNode } = actual;
    const { children: expectedChildren, ignoreSoftBreaks, ...expectedNode } = expected;

    if (JSON.stringify(actualNode) !== JSON.stringify(expectedNode)) return false;

    return ignoreSoftBreaks
      ? matchesPfmMeaning(
          actualChildren.filter((child) => !softBreak(child)),
          expectedChildren.filter((child) => !softBreak(child)),
        )
      : matchesPfmMeaning(actualChildren, expectedChildren);
  }

  return JSON.stringify(actual) === JSON.stringify(expected);
}

export function matchesPfmMeaning(actual: PfmMeaning, expected: PfmMeaning): boolean {
  return (
    actual.length === expected.length &&
    expected.every((node, index) => matchesNode(actual[index], node))
  );
}

function appendAroundEmbeds(cursor: Cursor, kind: string, meaning: Meaning, output: Syntax[]) {
  const parts = partsAroundEmbeds(cursor, kind, meaning);

  if (!parts) return false;

  if (kind === "list_item") {
    // Keep block children already emitted by the parser for loose and nested lists.
    output.push({
      tag: kind,
      extra: cursor.extra,
      attributes: semanticAttributes(cursor, kind),
      children: parts.flat(),
      // Rejoining the surviving content can change which retained line endings
      // the parser classifies as soft breaks in this tight item.
      ignoreSoftBreaks: meaning.tightList,
    });
  } else {
    output.push(
      ...parts.map((children, index): Syntax => ({
        tag: "paragraph",
        extra: 0,
        attributes: undefined,
        children,
        anchor: index === 0 ? meaning.anchors.get(cursor.index) : undefined,
      })),
    );
  }

  return true;
}

function appendContainer(cursor: Cursor, kind: string, meaning: Meaning, output: Syntax[]) {
  // The parser places line-backed HTML components inside text containers even though PFM displays them as blocks.
  if (appendAroundEmbeds(cursor, kind, meaning, output)) return;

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
    ...regionMeaning(region),
    anchor: meaning.anchors.get(cursor.index),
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

function anchoredNodes(content: PfmContent, source: string) {
  if (!/<!-- prep-vibe:block /i.test(source)) return new Map<number, BlockAnchor>();

  const directives = [...content.regions.values()].flatMap((region) =>
    "block" in region ? [region.block] : [],
  );

  return collectBlockTargets(content.tree, source, directives).anchorsByNode;
}

export function meaningOf(
  source: string,
  content: PfmContent,
  { links = [], embeds = [] }: { links?: readonly PfmLink[]; embeds?: readonly SourceRange[] } = {},
): PfmMeaning {
  const nodes: Syntax[] = [];
  const textSource = new SourceTextSource(content.tree.source);
  syntaxChildren(
    content.tree,
    {
      source,
      content,
      textSource,
      unlinked: new Set(links),
      omitted: embedNodes(content, embeds),
      anchors: anchoredNodes(content, source),
      tightList: false,
    },
    nodes,
  );

  return nodes;
}
