import MarkdownIt from "markdown-it";
import link from "markdown-it/lib/rules_inline/link.mjs";
import { range, type SourceRange } from "./pfm-tree";

type ResolvedLink = { span: SourceRange; destination: string };

export type LinkDefinitions = Readonly<Record<string, { href: string; title: string }>>;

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

export function codeBlockRanges(source: string) {
  const offsets = [0];

  for (const { index } of source.matchAll(/\n/g)) offsets.push(index + 1);

  const literals: SourceRange[] = [];

  for (const token of markdown.parse(source, { links: [], references: Object.create(null) })) {
    if ((token.type === "fence" || token.type === "code_block") && token.map) {
      literals.push(range(offsets[token.map[0]], offsets[token.map[1]] ?? source.length));
    }
  }

  return literals;
}

export function referenceKey(label: string) {
  return markdown.utils.normalizeReference(label);
}
