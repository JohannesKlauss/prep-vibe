import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import { directiveKinds, readDirectiveSpan } from "./pfm-directives";
import { replaceRanges, walk, type NoteContext, type PfmProjection } from "./pfm-tree";

type ReadingInput = { kind: "pfm"; safeSource: string } | { kind: "literal"; text: string };

const safeKinds = new Set([
  "text",
  "heading",
  "code_fence",
  "line_break",
  "paragraph",
  "code_span",
  "emphasis",
  "strong_emphasis",
  "thematic_break",
  "link",
  "image",
  "block_quote",
  "list",
  "list_item",
  "hard_break",
  "soft_break",
  "strikethrough",
  "superscript",
  "subscript",
  "table",
  "table_header",
  "table_row",
  "table_cell",
  "directive_leaf",
  "directive_container",
  "directive_label",
  "definition",
]);

function escapeLiteral(text: string) {
  return text.replace(/[!-/:-@[-`{-~]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function isSafeNode(kind: string, cursor: Cursor, context: NoteContext) {
  if (!safeKinds.has(kind)) {
    return false;
  }

  return !directiveKinds.has(kind) || !!readDirectiveSpan(cursor, kind, context);
}

export function prepareReading(
  markdownLf: string,
  projection: PfmProjection,
  context: NoteContext,
): ReadingInput {
  const conceal = projection.protected.map((span) => ({ span, replace: () => "" }));

  const fallback: ReadingInput = {
    kind: "literal",
    text: replaceRanges(markdownLf, conceal) ?? "",
  };

  if (projection.failed) {
    return fallback;
  }

  const edits = [
    ...projection.literal.map((span) => ({ span, replace: escapeLiteral })),
    ...conceal,
  ].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);

  const safeSource = replaceRanges(markdownLf, edits);

  if (safeSource === undefined) {
    return fallback;
  }

  try {
    const { nodes, source, errors } = parse_markdown_svelte(safeSource);
    let valid = !errors.size;

    walk(new Cursor(nodes, source), (kind, cursor) => {
      valid &&= isSafeNode(kind, cursor, context);

      return valid;
    });

    return valid ? { kind: "pfm", safeSource } : fallback;
  } catch {
    return fallback;
  }
}
