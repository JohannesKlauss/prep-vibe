import MarkdownIt from "markdown-it";
import { render_html } from "mdsvex/runtime";
import { range, replaceRanges, walkPfmSource, type SourceRange } from "./pfm-tree";
import { protectPfm } from "./pfm-protection";
import type { AuthoredLabel } from "./pfm-unlink-formatting";

type LinkProof = { span: SourceRange; authored: AuthoredLabel };

type UnlinkProof = {
  before: string;
  after: string;
  links: readonly LinkProof[];
  marked: boolean;
};

const markdown = new MarkdownIt({ html: false, linkify: false });

function unusedDestination(source: string) {
  let destination = "/prep-vibe-unlink-label";

  while (source.includes(destination)) destination += "x";

  return destination;
}

function parsedLinks(source: string) {
  const starts = new Set<number>();

  walkPfmSource(source, (kind, cursor) => {
    if (kind === "link") starts.add(cursor.start);

    return true;
  });

  return starts;
}

function forcePfmLabel({ label, value, syntax }: AuthoredLabel) {
  return Array.from(value.matchAll(/[[\]]/g), ({ index }) => index).flatMap((index) => {
    if (syntax.formatting.has(index) || value[index - 1] === "\\") return [];

    const at = label.fromUtf16 + index;

    return { span: range(at, at), replace: () => "\\" };
  });
}

function tagApprovedLinks(proof: UnlinkProof, destination: string) {
  const parsed = proof.marked ? parsedLinks(proof.before) : undefined;

  const edits = proof.links.flatMap(({ span, authored }) => {
    const closing = range(authored.label.toUtf16, span.toUtf16);
    const tag = { span: closing, replace: () => `](${destination})` };
    const literalBrackets = parsed && !parsed.has(span.fromUtf16) ? forcePfmLabel(authored) : [];

    return [...literalBrackets, tag];
  });

  return replaceRanges(
    proof.before,
    edits.sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16),
  );
}

function normalizeRenderedText(html: string) {
  let rendered = html.replaceAll("&#32;", " ").replaceAll("&#9;", "\t");
  const adjacent = /<\/(em|strong|s|del|sub|sup)><\1>/g;

  // Matching styles can meet after the links disappear without changing visible text.
  while (rendered.match(adjacent)) rendered = rendered.replace(adjacent, "");

  return rendered.replaceAll("<p></p>", "").trim();
}

function visibleSource(source: string) {
  return (
    replaceRanges(
      source,
      protectPfm(source).ranges.map((span) => ({ span, replace: () => "" })),
    ) ?? source
  );
}

function sameRenderedContent(proof: UnlinkProof) {
  const destination = unusedDestination(proof.before);
  const tagged = tagApprovedLinks(proof, destination);

  if (tagged === undefined) return false;

  const render = proof.marked ? render_html : (source: string) => markdown.render(source);
  const approvedTag = new RegExp(`<a href="${destination}">([\\s\\S]*?)</a>`, "g");
  const expected = render(visibleSource(tagged)).replace(approvedTag, "$1");

  return (
    normalizeRenderedText(expected) === normalizeRenderedText(render(visibleSource(proof.after)))
  );
}

export function preservesUnlinkedContent(proof: UnlinkProof) {
  try {
    return sameRenderedContent(proof);
  } catch {
    return false;
  }
}
