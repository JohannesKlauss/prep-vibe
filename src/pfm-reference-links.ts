import MarkdownIt from "markdown-it";
import reference from "markdown-it/lib/rules_block/reference.mjs";
import type Token from "markdown-it/lib/token.mjs";
import link from "markdown-it/lib/rules_inline/link.mjs";
import { range, type SourceRange } from "./pfm-tree";

type ResolvedLink = { span: SourceRange; destination: string };

type LinkDefinition = { href: string; title: string };

export type LinkDefinitions = Readonly<Record<string, LinkDefinition>>;

type LocatedDefinition = { key: string; value: LinkDefinition; span: SourceRange };

type BlockScan = { definitions: LocatedDefinition[]; references: Record<string, LinkDefinition> };

type InlineScan = { links: ResolvedLink[]; references: LinkDefinitions };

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

markdown.inline.ruler.at("link", (state, silent) => {
  const start = state.pos;
  const nextToken = state.tokens.length;

  if (!link(state, silent)) return false;

  if (!silent) {
    const scan: InlineScan = state.env;
    const token = state.tokens.slice(nextToken).find((token) => token.type === "link_open");
    const destination = token?.attrGet("href");

    if (destination) scan.links.push({ span: range(start, state.pos), destination });
  }

  return true;
});

export function inlineMarkdownLinks(source: string, references: LinkDefinitions) {
  const links: ResolvedLink[] = [];
  const scan: InlineScan = { references, links };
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

function codeBlockRanges(source: string, tokens: readonly Token[]) {
  const offsets = [0];

  for (const { index } of source.matchAll(/\n/g)) offsets.push(index + 1);

  const literals: SourceRange[] = [];

  for (const { type, map } of tokens) {
    if (!map) continue;

    if (type !== "fence" && type !== "code_block") continue;

    literals.push(range(offsets[map[0]], offsets[map[1]] ?? source.length));
  }

  return literals;
}

export function markdownBlocks(source: string) {
  const scan: BlockScan = { definitions: [], references: {} };
  const tokens: Token[] = [];
  markdown.block.parse(source, markdown, scan, tokens);

  return { definitions: scan.definitions, code: codeBlockRanges(source, tokens) };
}

export function referenceKey(label: string) {
  return markdown.utils.normalizeReference(label);
}

export function markdownHref(destination: string) {
  return markdown.normalizeLink(markdown.utils.unescapeAll(destination));
}
