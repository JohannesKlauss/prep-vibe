import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: false, linkify: false });

// This slice displays the note locally. Keep link labels and image descriptions readable.
markdown.renderer.rules.link_open = () => '<span class="note-link">';

markdown.renderer.rules.link_close = () => "</span>";

markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);

function noteBody(source: string): string {
  return source
    .replace(/^\uFEFF/, "")
    .replace(/^(---|\+\+\+)\n[\s\S]*?^\1[ \t]*(?:\n|$)/m, (metadata, _delimiter, offset) =>
      offset === 0 ? "" : metadata,
    )
    .replace(/^(?:\s*<!--[\s\S]*?-->\s*)+/, "");
}

export function leadingTitle(source: string): string | undefined {
  const [opening, inline] = markdown.parse(noteBody(source), {});

  if (opening?.type !== "heading_open" || inline?.type !== "inline") {
    return undefined;
  }

  return (
    inline.children
      ?.map((token) =>
        token.type === "softbreak" || token.type === "hardbreak" ? " " : token.content,
      )
      .join("")
      .trim() || undefined
  );
}

export function renderNote(source: string): string {
  return markdown.render(noteBody(source));
}
