import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: false, linkify: false });

// This slice displays the note locally. Keep link labels and image descriptions readable.
markdown.renderer.rules.link_open = () => '<span class="note-link">';

markdown.renderer.rules.link_close = () => "</span>";

markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);

function hasFrontmatterProperties(line: string, format: "yaml" | "toml") {
  if (format === "yaml") {
    return line.search(/:(?=[ \t]|$)/) > 0;
  }

  return line.indexOf("=") > 0 || (line.startsWith("[") && line.endsWith("]"));
}

export function readFrontmatter(source: string) {
  const opening = /^(?:[ \t]*\n)*(---|\+\+\+)[ \t]*\n/.exec(source);

  if (!opening) {
    return undefined;
  }

  const content = source.slice(opening[0].length);
  const format = opening[1] === "---" ? "yaml" : "toml";

  const closing = (
    format === "yaml" ? /(?<=^|\n)(?:---|\.\.\.) *(?=\n|$)/ : /(?<=^|\n)\+\+\+ *(?=\n|$)/
  ).exec(content);

  if (!closing) {
    return undefined;
  }

  // Keep this recognition rule in sync with read_catalog_properties in the Rust catalog.
  const header = content.slice(0, closing.index);

  const first = header
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));

  return first && hasFrontmatterProperties(first, format)
    ? {
        format,
        header,
        start: opening[0].length,
        end: opening[0].length + closing.index + closing[0].length,
      }
    : undefined;
}

function noteBody(source: string): string {
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

  return normalized
    .slice(readFrontmatter(normalized)?.end ?? 0)
    .replace(/^(?:\s*<!--[\s\S]*?-->\s*)+/, "");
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

const markdownPunctuation = /[!-/:-@[-`{-~]/g;

export function escapeMarkdownPunctuation(text: string) {
  return text.replace(markdownPunctuation, (char) => `&#${char.charCodeAt(0)};`);
}

export function markdownPunctuationOffsets(text: string) {
  return Array.from(text.matchAll(markdownPunctuation), ({ index }) => index);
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
