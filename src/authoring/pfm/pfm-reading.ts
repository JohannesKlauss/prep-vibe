import { ChangeSet, MapMode } from "@codemirror/state";
import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import type { ParsePlugin } from "@mdsvex/parse";
import { readingPlugin, type ReadingDecoration } from "./pfm-reading-plugin";
import { directiveKinds, readDirectiveSpan } from "./pfm-directives";
import { suppressStatTitle } from "../blocks/pfm-block-catalog";
import {
  escapeMarkdownPunctuation,
  markdownPunctuationOffsets,
} from "../../campaign/notes/note-document";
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
  return literal.flatMap(({ fromUtf16: start, toUtf16: end }) =>
    markdownPunctuationOffsets(source.slice(start, end)).map((offset) => {
      const from = start + offset;

      return { span: range(from, from + 1), replace: escapeMarkdownPunctuation };
    }),
  );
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
    renderedStart: (offset: number) => changes.mapPos(offset, 1, MapMode.TrackAfter),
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
  offsets: () => ReturnType<typeof readingOffsets>,
  positions: readonly PositionedDecoration[],
) {
  if (!positions.length) return;

  const mapped = new Map<number, ReadingDecoration>();
  const { renderedStart } = offsets();

  for (const { start, decoration } of positions) {
    const rendered = renderedStart(start);

    if (rendered !== null) mapped.set(rendered, decoration);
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

function isSafePfm(sourceText: string, context: NoteContext) {
  const { nodes, source, errors } = parse_markdown_svelte(sourceText);
  let valid = !errors.size;

  walk(new Cursor(nodes, source), (kind, cursor) => {
    valid &&= isSafeNode(kind, cursor, context);

    return valid;
  });

  return valid;
}

function prepareOffsets(source: string, edits: readonly ReadingEdit[]) {
  let offsets: ReturnType<typeof readingOffsets> | undefined;

  return () => (offsets ??= readingOffsets(source, edits));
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

  const literal: ReadingInput = { kind: "literal", text: replaceRanges(markdownLf, conceal) ?? "" };
  const fallback = { content: literal, offsets: prepareOffsets(markdownLf, conceal) };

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
    if (!isSafePfm(safeSource, context)) return fallback;

    const offsets = prepareOffsets(markdownLf, edits);
    const plugins = readingPlugins(offsets, readingDecorations(projection, context));

    const content: ReadingInput = plugins
      ? { kind: "pfm", safeSource, plugins }
      : { kind: "pfm", safeSource };

    return { content, offsets };
  } catch {
    return fallback;
  }
}
