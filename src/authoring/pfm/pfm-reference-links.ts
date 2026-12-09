import MarkdownIt from "markdown-it";
import reference from "markdown-it/lib/rules_block/reference.mjs";
import type Token from "markdown-it/lib/token.mjs";
import link from "markdown-it/lib/rules_inline/link.mjs";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";
import { range, type SourceRange } from "./pfm-tree";

export type LocatedLink = {
  span: SourceRange;
  destination: string;
  label?: SourceRange;
  form: "inline" | "reference" | "shortcut";
};

type LinkDefinition = { href: string; title: string };

export type LinkDefinitions = Readonly<Record<string, LinkDefinition>>;

type LocatedDefinition = { key: string; value: LinkDefinition; span: SourceRange };

type BlockScan = { definitions: LocatedDefinition[]; references: Record<string, LinkDefinition> };

type InlineScan = {
  links: LocatedLink[];
  references: LinkDefinitions;
  offset: number;
  active?: StateInline;
};

type InlineLine = { indent: string; from: number; length: number };

const markdown = new MarkdownIt({ html: true });

markdown.inline.ruler.before("link", "legacy_wikilink", (state, silent) => {
  if (!state.src.startsWith("[[", state.pos) && !state.src.startsWith("![[", state.pos))
    return false;

  const match = /^(?:!)?\[\[[^\]\n]+\]\]/.exec(state.src.slice(state.pos, state.posMax));

  if (!match) return false;

  if (!silent) state.pending += match[0];
  state.pos += match[0].length;

  return true;
});

function offsetSpan({ offset }: InlineScan, span: SourceRange) {
  return range(offset + span.fromUtf16, offset + span.toUtf16);
}

export function linkForm(suffix: string): LocatedLink["form"] {
  if (suffix === "") return "shortcut";

  if (suffix.startsWith("[") && suffix.endsWith("]")) return "reference";

  return "inline";
}

function inlineLinkSyntax(state: StateInline, span: SourceRange) {
  const end = state.md.helpers.parseLinkLabel(state, span.fromUtf16, true);
  const form = linkForm(state.src.slice(end + 1, span.toUtf16));
  const label = range(span.fromUtf16 + 1, end);

  return { label: form === "shortcut" ? undefined : label, form };
}

const tokenize = markdown.inline.tokenize.bind(markdown.inline);

markdown.inline.tokenize = (state) => {
  const scan: InlineScan = state.env;
  const caller = scan.active;
  const previous = scan.offset;

  if (caller && caller !== state) {
    // Image alt text starts a new inline state over the substring after ![.
    if (!caller.src.startsWith("![", caller.pos)) throw new Error("Unmapped inline source");
    scan.offset += caller.pos + 2;
  }

  scan.active = state;

  try {
    tokenize(state);
  } finally {
    scan.active = caller;
    scan.offset = previous;
  }
};

markdown.inline.ruler.at("link", (state, silent) => {
  const start = state.pos;
  const nextToken = state.tokens.length;

  if (!link(state, silent)) return false;

  if (!silent) {
    const scan: InlineScan = state.env;
    const token = state.tokens.slice(nextToken).find((token) => token.type === "link_open");
    const destination = token?.attrGet("href");

    if (destination) {
      const span = range(start, state.pos);
      const { label, form } = inlineLinkSyntax(state, span);

      scan.links.push({
        span: offsetSpan(scan, span),
        destination,
        form,
        label: label && offsetSpan(scan, label),
      });
    }
  }

  return true;
});

export function inlineMarkdownLinks(source: string, references: LinkDefinitions) {
  const links: LocatedLink[] = [];
  const scan: InlineScan = { references, links, offset: 0 };
  markdown.parseInline(source, scan);

  return links;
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
  const fences: SourceRange[] = [];

  for (const { type, map } of tokens) {
    if (!map) continue;

    if (type !== "fence" && type !== "code_block") continue;

    const span = range(offsets[map[0]], offsets[map[1]] ?? source.length);
    literals.push(span);

    if (type === "fence") fences.push(span);
  }

  return { code: literals, fences };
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
): LocatedLink[] {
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

  return inlineMarkdownLinks(locations.map(({ text }) => text).join("\n"), references).map(
    ({ span, label, ...link }) => ({
      ...link,
      span: range(sourceOffset(span.fromUtf16), sourceOffset(span.toUtf16 - 1) + 1),
      label: label && range(sourceOffset(label.fromUtf16 - 1) + 1, sourceOffset(label.toUtf16)),
    }),
  );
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
    ...codeBlockRanges(source, tokens, offsets),
    multiline,
  };
}

export function referenceKey(label: string) {
  return markdown.utils.normalizeReference(label);
}

export function markdownHref(destination: string) {
  return markdown.normalizeLink(markdown.utils.unescapeAll(destination));
}
