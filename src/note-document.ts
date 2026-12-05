import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: false, linkify: false });

// This slice displays the note locally. Keep link labels and image descriptions readable.
markdown.renderer.rules.link_open = () => '<span class="note-link">';

markdown.renderer.rules.link_close = () => "</span>";

markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);

function hasFrontmatterProperties(line: string, yaml: boolean) {
  if (yaml) {
    return line.search(/:(?=[ \t]|$)/) > 0;
  }

  return line.indexOf("=") > 0 || (line.startsWith("[") && line.endsWith("]"));
}

function frontmatter(source: string) {
  const opening = /^(?:[ \t]*\n)*(---|\+\+\+)[ \t]*\n/.exec(source);

  if (!opening) {
    return undefined;
  }

  const content = source.slice(opening[0].length);
  const yaml = opening[1] === "---";
  const closing = (yaml ? /^(?:---|\.\.\.) *$/m : /^\+\+\+ *$/m).exec(content);

  if (!closing) {
    return undefined;
  }

  // Keep this recognition rule in sync with leading_heading in the Rust catalog.
  const header = content.slice(0, closing.index);

  const first = header
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));

  return first && hasFrontmatterProperties(first, yaml)
    ? { yaml, header, end: opening[0].length + closing.index + closing[0].length }
    : undefined;
}

export function frontmatterEnd(source: string): number {
  return frontmatter(source)?.end ?? 0;
}

export function yamlFrontmatter(source: string): string | undefined {
  const metadata = frontmatter(source);

  return metadata?.yaml ? metadata.header : undefined;
}

function noteBody(source: string): string {
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

  return normalized.slice(frontmatterEnd(normalized)).replace(/^(?:\s*<!--[\s\S]*?-->\s*)+/, "");
}

const headingBreaks = new Set(["softbreak", "hardbreak"]);

function inlineText(tokens: import("markdown-it/lib/token.mjs").default[] | null) {
  return (
    tokens?.map((token) => (headingBreaks.has(token.type) ? " " : token.content)).join("") ?? ""
  );
}

export function wikiLinkLabels(source: string): string {
  return source.replace(/\[\[([^\]\n]+)\]\]/g, (_, reference: string) => {
    const [path, label] = reference.split("|", 2);

    return label ?? path.slice(path.lastIndexOf("/") + 1);
  });
}

export function markdownText(source: string): string {
  return markdown
    .parse(wikiLinkLabels(source), {})
    .flatMap((token) => {
      if (token.type === "inline") return [inlineText(token.children)];

      return token.type === "fence" || token.type === "code_block" ? [token.content] : [];
    })
    .join(" ");
}

export function leadingTitle(source: string): string | undefined {
  const [opening, inline] = markdown.parse(noteBody(source), {});

  if (opening?.type !== "heading_open" || inline?.type !== "inline") {
    return undefined;
  }

  return inlineText(inline.children).trim() || undefined;
}

export function renderNote(source: string): string {
  return markdown.render(noteBody(source));
}
