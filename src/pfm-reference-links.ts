import MarkdownIt from "markdown-it";
import reference from "markdown-it/lib/rules_block/reference.mjs";
import type Token from "markdown-it/lib/token.mjs";
import image from "markdown-it/lib/rules_inline/image.mjs";
import link from "markdown-it/lib/rules_inline/link.mjs";
import { range, type SourceRange } from "./pfm-tree";

type ResolvedLink = { span: SourceRange; destination: string; label?: SourceRange };

type LinkDefinition = { href: string; title: string };

export type LinkDefinitions = Readonly<Record<string, LinkDefinition>>;

type LocatedDefinition = { key: string; value: LinkDefinition; span: SourceRange };

type BlockScan = { definitions: LocatedDefinition[]; references: Record<string, LinkDefinition> };

type MarkdownLinks = { links: ResolvedLink[]; images: SourceRange[] };

type InlineScan = MarkdownLinks & { references: LinkDefinitions };

type InlineInput = { text: string; references: LinkDefinitions };

type InlineFragment = InlineInput & { fromUtf16: number };

type InlineLine = { indent: string; from: number; length: number };

const markdown = new MarkdownIt({ html: true });

markdown.inline.ruler.at("image", (state, silent) => {
  if (silent) return image(state, true);

  const scan: InlineScan = state.env;
  const start = state.pos;
  const linkCount = scan.links.length;
  const imageCount = scan.images.length;
  const recognized = image(state, false);

  // The alt text is parsed separately. Its offsets belong to that substring.
  scan.links.length = linkCount;
  scan.images.length = imageCount;

  if (recognized) scan.images.push(range(start, state.pos));

  return recognized;
});

markdown.inline.ruler.before("link", "legacy_wikilink", (state, silent) => {
  if (!state.src.startsWith("[[", state.pos) && !state.src.startsWith("![[", state.pos))
    return false;

  const match = /^(?:!)?\[\[[^\]\n]+\]\]/.exec(state.src.slice(state.pos, state.posMax));

  if (!match) return false;

  if (!silent) state.pending += match[0];
  state.pos += match[0].length;

  return true;
});

markdown.inline.ruler.at("link", (state, silent) => {
  const start = state.pos;
  const nextToken = state.tokens.length;

  if (!link(state, silent)) return false;

  if (!silent) {
    const scan: InlineScan = state.env;
    const token = state.tokens.slice(nextToken).find((token) => token.type === "link_open");
    const destination = token?.attrGet("href");

    if (destination) {
      const labelEnd = state.md.helpers.parseLinkLabel(state, start, true);
      const inline = labelEnd >= 0 && state.src[labelEnd + 1] === "(" && state.pos > labelEnd + 2;
      scan.links.push({
        span: range(start, state.pos),
        destination,
        label: inline ? range(start + 1, labelEnd) : undefined,
      });
    }
  }

  return true;
});

function scanInline({ text, references }: InlineInput) {
  const scan: InlineScan = { references, links: [], images: [] };
  markdown.parseInline(text, scan);

  return scan;
}

function sourceLocations(
  { links, images }: MarkdownLinks,
  sourceOffset: (offset: number) => number,
) {
  const mappedSpan = ({ fromUtf16, toUtf16 }: SourceRange) =>
    range(sourceOffset(fromUtf16), sourceOffset(toUtf16 - 1) + 1);

  return {
    links: links.map(({ span, destination, label }) => ({
      span: mappedSpan(span),
      destination,
      label: label && range(sourceOffset(label.fromUtf16), sourceOffset(label.toUtf16)),
    })),
    images: images.map(mappedSpan),
  };
}

export function inlineMarkdownLinks(fragment: InlineFragment) {
  return sourceLocations(scanInline(fragment), (position) => fragment.fromUtf16 + position);
}

markdown.block.ruler.at("reference", (state, start, end, silent) => {
  if (silent) return reference(state, start, end, true);

  const scan: BlockScan = state.env;
  const previous = scan.references;
  scan.references = {};
  const recognized = reference(state, start, end, false);

  for (const [key, value] of Object.entries(scan.references)) {
    const span = range(state.bMarks[start] + state.tShift[start], state.eMarks[state.line - 1]);
    scan.definitions.push({ key, value, span });

    if (!Object.hasOwn(previous, key)) previous[key] = value;
  }

  scan.references = previous;

  return recognized;
});

function codeBlockRanges(source: string, tokens: readonly Token[], offsets: readonly number[]) {
  const literals: SourceRange[] = [];

  for (const { type, map } of tokens) {
    if (!map) continue;

    if (type !== "fence" && type !== "code_block") continue;

    literals.push(range(offsets[map[0]], offsets[map[1]] ?? source.length));
  }

  return literals;
}

function locateInlineLines(
  source: string,
  offsets: readonly number[],
  startLine: number,
  content: string,
): InlineLine[] {
  return content.split("\n").map((line, index) => {
    // The block parser removes quote and list markers, and may expand an indent tab.
    // The remaining text is copied verbatim from the corresponding source line.
    const text = line.replace(/^[\t ]+/, "");
    const start = offsets[startLine + index];
    const end = (offsets[startLine + index + 1] ?? source.length + 1) - 1;
    const position = source.slice(start, end).lastIndexOf(text);

    if (position === -1) throw new Error("Could not locate Markdown inline content");

    return {
      indent: line.slice(0, line.length - text.length),
      from: start + position,
      length: text.length,
    };
  });
}

export function multilineMarkdownLinks(
  lines: readonly InlineLine[],
  readableSource: string,
  references: LinkDefinitions,
) {
  let offset = 0;

  const locations = lines.map(({ indent, from, length }) => {
    const start = offset + indent.length;
    const text = indent + readableSource.slice(from, from + length);
    offset += text.length + 1;

    return { start, text, from };
  });

  const sourceOffset = (position: number) => {
    const line = locations.findLast(({ start }) => start <= position)!;

    return line.from + position - line.start;
  };

  const text = locations.map(({ text }) => text).join("\n");

  return sourceLocations(scanInline({ text, references }), sourceOffset);
}

export function markdownBlocks(source: string) {
  const scan: BlockScan = { definitions: [], references: {} };
  const tokens: Token[] = [];
  markdown.block.parse(source, markdown, scan, tokens);
  const offsets = [0];

  for (const { index } of source.matchAll(/\n/g)) offsets.push(index + 1);

  const multiline = tokens.flatMap(({ type, content, map }) =>
    type === "inline" && map && content.includes("\n")
      ? [locateInlineLines(source, offsets, map[0], content)]
      : [],
  );

  return {
    definitions: scan.definitions,
    code: codeBlockRanges(source, tokens, offsets),
    multiline,
  };
}

export function referenceKey(label: string) {
  return markdown.utils.normalizeReference(label);
}

export function markdownHref(destination: string) {
  return markdown.normalizeLink(markdown.utils.unescapeAll(destination));
}
