import { ChangeSet } from "@codemirror/state";
import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import type { ParsePlugin } from "@mdsvex/parse";
import { readingPlugin, type ReadingDecoration } from "./pfm-reading-plugin";
import { directiveKinds, readDirectiveSpan } from "./pfm-directives";
import { suppressStatTitle } from "./pfm-block-catalog";
import { escapeMarkdownPunctuation, markdownPunctuationOffsets } from "./note-document";
import {
  range,
  replaceRanges,
  walk,
  type AuthoredDirective,
  type NoteContext,
  type PfmProjection,
  type SourceRange,
} from "./pfm-tree";

type ReadingInput =
  | { kind: "pfm"; safeSource: string; plugins?: ParsePlugin[] }
  | { kind: "literal"; text: string };

type ReadingEdit = { span: SourceRange; replace: (text: string) => string };

function escapeLiteralEdits(source: string, literal: readonly SourceRange[]) {
  const edits: ReadingEdit[] = [];

  for (const { fromUtf16: start, toUtf16: end } of literal) {
    for (const offset of markdownPunctuationOffsets(source.slice(start, end))) {
      const from = start + offset;
      edits.push({ span: range(from, from + 1), replace: escapeMarkdownPunctuation });
    }
  }

  return edits;
}

function readingOffsets(source: string, edits: readonly ReadingEdit[]) {
  const changes = ChangeSet.of(
    edits.map(({ span: { fromUtf16: from, toUtf16: to }, replace }) => ({
      from,
      to,
      insert: replace(source.slice(from, to)),
    })),
    source.length,
  ).desc;

  const inverted = changes.invertedDesc;

  return {
    fromSource: (offset: number) => changes.mapPos(offset, 1),
    toSource: (offset: number, association: -1 | 1) => inverted.mapPos(offset, association),
  };
}

type PositionedDecoration = { start: number; decoration: ReadingDecoration };

function embedDecorations(previews: PfmProjection["blockPreviews"]) {
  const decorations: PositionedDecoration[] = [];

  for (const preview of previews) {
    if ("label" in preview) {
      decorations.push({
        start: preview.range.fromUtf16,
        decoration: { kind: "embed-preview", label: preview.label },
      });
    }
  }

  return decorations;
}

function readingDecorations(projection: PfmProjection, context: NoteContext) {
  const decorations = embedDecorations(projection.blockPreviews);

  const title =
    context.title ?? context.campaign.notes.find((note) => note.path === context.path)?.title;

  for (const { value, opening } of projection.directives) {
    if (!("body" in value)) {
      continue;
    }

    decorations.push({
      start: opening.fromUtf16,
      decoration: {
        kind: "heading",
        layout: value.kind,
        repeatsTitle: suppressStatTitle(value, title),
      },
    });

    const fieldList = fieldListDecoration(value);

    if (fieldList) {
      decorations.push(fieldList);
    }
  }

  for (const item of projection.blocks) {
    if (item.kind === "list-item" && item.task) {
      decorations.push({
        start: item.range.fromUtf16,
        decoration: { kind: "task", markerFrom: item.task.range.fromUtf16 },
      });
    }
  }

  return decorations.sort((a, b) => a.start - b.start);
}

function fieldListDecoration(value: AuthoredDirective): PositionedDecoration | undefined {
  if (!("reference" in value) || value.reference.kind !== "fields") {
    return undefined;
  }

  const fields = value.reference;

  return {
    start: fields.list.fromUtf16,
    decoration: { kind: "fields", layout: value.kind, count: fields.rows.length },
  };
}

function readingPlugins(
  source: string,
  edits: readonly ReadingEdit[],
  positions: readonly PositionedDecoration[],
) {
  const mapped = new Map<number, ReadingDecoration>();
  let next = 0;
  let shift = 0;

  for (const { start, decoration } of positions) {
    let edit = edits[next];

    while (edit && edit.span.toUtf16 <= start) {
      const text = source.slice(edit.span.fromUtf16, edit.span.toUtf16);
      shift += edit.replace(text).length - text.length;
      next += 1;
      edit = edits[next];
    }

    if (!edit || start < edit.span.fromUtf16) {
      mapped.set(start + shift, decoration);
    }
  }

  return mapped.size ? [readingPlugin(mapped)] : undefined;
}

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
  anchorRanges: readonly SourceRange[],
) {
  const anchors = new Set(anchorRanges);

  const conceal = projection.protected.map((span) => ({
    span,
    replace: (text: string) => (anchors.has(span) && text.endsWith("\n") ? "\n" : ""),
  }));

  function projected(content: ReadingInput, edits: readonly ReadingEdit[]) {
    return { content, offsets: () => readingOffsets(markdownLf, edits) };
  }

  const fallback = projected(
    {
      kind: "literal",
      text: replaceRanges(markdownLf, conceal) ?? "",
    },
    conceal,
  );

  if (projection.failed) {
    return fallback;
  }

  const edits = [...escapeLiteralEdits(markdownLf, projection.literal), ...conceal].sort(
    (a, b) => a.span.fromUtf16 - b.span.fromUtf16,
  );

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

    if (!valid) {
      return fallback;
    }

    const plugins = readingPlugins(markdownLf, edits, readingDecorations(projection, context));

    const content = plugins
      ? { kind: "pfm" as const, safeSource, plugins }
      : { kind: "pfm" as const, safeSource };

    return projected(content, edits);
  } catch {
    return fallback;
  }
}
