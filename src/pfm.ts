import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import { Option } from "byenull";
import * as v from "valibot";
import type { Campaign, NotePath } from "./campaign-workspace";
import { markerEnd, metadataEnd, protectedComments, wholeCommentLine } from "./note-protection";

export type SourceRange = { fromUtf16: number; toUtf16: number };

export type NoteContext = { campaign: Campaign; path: NotePath };

export type NoteLink =
  | { kind: "campaign-note"; path: NotePath; fragment: string }
  | { kind: "inert"; destination: string };

type InlineSpan =
  | { kind: "strong" | "emphasis" | "code"; range: SourceRange; content: SourceRange }
  | { kind: "link"; range: SourceRange; content: SourceRange; target: NoteLink };

export type ListItem = {
  kind: "list-item";
  range: SourceRange;
  marker: SourceRange;
  ordered: boolean;
  listFrom: number;
  parentFrom: number | null;
};

type BlockSpan =
  | { kind: "heading"; range: SourceRange; content: SourceRange; level: number }
  | ListItem;

export type Directive =
  | { kind: "npc-stat-block"; label: string; note: NoteLink }
  | { kind: "callout"; label: string; tone: "info" | "warning" }
  | { kind: "timeline"; label: string };

type DirectiveSpan = {
  value: Directive;
  range: SourceRange;
  opening: SourceRange;
  body: Option.Option<SourceRange>;
  closing: Option.Option<SourceRange>;
};

export type PfmProjection = {
  inline: readonly InlineSpan[];
  blocks: readonly BlockSpan[];
  directives: readonly DirectiveSpan[];
  protected: readonly SourceRange[];
  literal: readonly SourceRange[];
  verbatim: readonly SourceRange[];
  escapes: readonly SourceRange[];
  failed: boolean;
};

const argsSchema = v.record(v.string(), v.string());

function range(fromUtf16: number, toUtf16: number): SourceRange {
  return { fromUtf16, toUtf16 };
}

export function resolveNoteLink(context: NoteContext, destination: string): NoteLink {
  const inert: NoteLink = { kind: "inert", destination };
  const hash = destination.indexOf("#");
  const rawPath = hash < 0 ? destination : destination.slice(0, hash);
  const fragment = hash < 0 ? "" : destination.slice(hash + 1);

  if (/%(?:2f|5c)|[:?]/i.test(rawPath)) {
    return inert;
  }

  let decoded: string;

  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return inert;
  }

  if (/^\s|^\/|[\\\p{Cc}]/u.test(decoded) || (decoded === "" && hash < 0)) {
    return inert;
  }

  const parts = context.path.split("/");

  if (decoded) {
    parts.pop();

    for (const part of decoded.split("/")) {
      if (part === "..") {
        if (!parts.pop()) {
          return inert;
        }
      } else if (part && part !== ".") {
        parts.push(part);
      }
    }
  }

  const path = parts.join("/");

  const entry =
    context.campaign.notes.find((note) => note.path === path) ??
    context.campaign.notes.find((note) => note.path.normalize() === path.normalize());

  return entry ? { kind: "campaign-note", path: entry.path, fragment } : inert;
}

function readDirective(
  name: string,
  label: string,
  args: Record<string, string>,
  context: NoteContext,
) {
  switch (name) {
    case "NpcStatBlock":
      return args.note && Object.keys(args).length === 1
        ? ({
            kind: "npc-stat-block",
            label,
            note: resolveNoteLink(context, args.note),
          } satisfies Directive)
        : undefined;
    case "Callout":
      return Object.keys(args).every((key) => key === "kind") &&
        (args.kind === undefined || args.kind === "info" || args.kind === "warning")
        ? ({ kind: "callout", label, tone: args.kind ?? "info" } satisfies Directive)
        : undefined;
    case "Timeline":
      return Object.keys(args).length === 0
        ? ({ kind: "timeline", label } satisfies Directive)
        : undefined;
  }
}

function readDirectiveSpan(
  cursor: Cursor,
  kind: string,
  context: NoteContext,
): DirectiveSpan | undefined {
  const meta = cursor.meta();
  const name = v.safeParse(v.string(), meta?.name);
  const args = v.safeParse(argsSchema, meta?.args ?? {});
  const source = cursor.source;
  const raw = source.slice(cursor.start, cursor.end);
  const openingEnd = cursor.start + (raw.indexOf("\n") < 0 ? raw.length : raw.indexOf("\n"));
  const label = source.slice(cursor.value_start, cursor.value_end);

  if (!name.success || !args.success || !label || kind === "directive_inline") {
    return undefined;
  }

  const value = readDirective(name.output, label, args.output, context);

  if (!value || (kind === "directive_leaf") !== (value.kind === "npc-stat-block")) {
    return undefined;
  }

  const opening = range(cursor.start, openingEnd);
  const outer = range(cursor.start, cursor.end);

  if (kind === "directive_leaf") {
    return { value, range: outer, opening, body: Option.none(), closing: Option.none() };
  }

  const contentEnd = cursor.end - Number(source[cursor.end - 1] === "\n");
  const closerStart = source.lastIndexOf("\n", contentEnd - 1) + 1;

  const closer = /^[ \t]*(?:(?:>[ \t]*)*)(:{3,})[ \t]*$/.exec(
    source.slice(closerStart, contentEnd),
  );

  const openCount = /^:+/.exec(raw)?.[0].length ?? 0;

  if (!closer || closer[1].length < openCount || closerStart <= openingEnd) {
    return undefined;
  }

  if (cursor.goto_first_child()) {
    do {
      if (cursor.end > closerStart) {
        cursor.goto_parent();

        return undefined;
      }
    } while (cursor.goto_next_sibling());

    cursor.goto_parent();
  }

  return {
    value,
    range: outer,
    opening,
    body: Option.some(range(openingEnd + 1, closerStart)),
    closing: Option.some(range(closerStart, contentEnd)),
  };
}

function concealedRanges(source: string): SourceRange[] {
  const end = markerEnd(source) || metadataEnd(source);

  const protectedRanges = protectedComments(source).map((comment) => {
    const { from, to } = wholeCommentLine(source, comment);

    return range(from, to);
  });

  if (end) {
    protectedRanges.unshift(range(0, end));
  }

  return protectedRanges;
}

function intersects(first: SourceRange, second: SourceRange) {
  return first.fromUtf16 < second.toUtf16 && second.fromUtf16 < first.toUtf16;
}

// These nodes can represent source syntax whose default runtime rendering is
// inappropriate for campaign notes. A second parse checks the reader's input.
const literalKinds = new Set([
  "html",
  "html_comment",
  "mustache",
  "svelte_tag",
  "svelte_block",
  "svelte_branch",
  "frontmatter",
  "import_statement",
  "footnote_reference",
  "footnote_definition",
]);

function escapedTextStart(cursor: Cursor) {
  const { start, source } = cursor;

  // The parser starts a new text node after a consumed escape.
  return source[start - 1] === "\\" && /[\p{P}\p{S}]/u.test(source[start]);
}

function visibleInlines(
  cursor: Cursor,
  kind: string,
  context: NoteContext,
  parentEnd: number,
): InlineSpan | undefined {
  const outer = range(cursor.start, cursor.end);
  const content = range(cursor.value_start, cursor.value_end);
  const source = cursor.source;
  const text = source.slice(content.fromUtf16, content.toUtf16);

  if (
    !text ||
    text.includes("\n") ||
    content.fromUtf16 <= outer.fromUtf16 ||
    content.toUtf16 >= outer.toUtf16
  ) {
    return undefined;
  }

  switch (kind) {
    case "emphasis":
    case "strong_emphasis":
      return {
        kind: kind === "emphasis" ? "emphasis" : "strong",
        range: range(
          outer.fromUtf16,
          outer.toUtf16 + Number(cursor.end < parentEnd && source[cursor.end] === "|"),
        ),
        content,
      };
    case "code_span":
      return text.trim() === text && source[cursor.start] === "`"
        ? { kind: "code", range: outer, content }
        : undefined;
    case "link": {
      const href = v.safeParse(v.string(), cursor.meta()?.href);
      const escapes: SourceRange[] = [];
      const code: SourceRange[] = [];

      walk(cursor, (child, node) => {
        const from = node.start - 1;

        if (child === "code_span") {
          code.push(range(node.start, node.end));

          return false;
        }

        if (child === "text" && from >= content.fromUtf16 && escapedTextStart(node)) {
          escapes.push(range(from, node.start));
        }

        return true;
      });

      const escapesAt = new Set(escapes.map(({ fromUtf16 }) => fromUtf16 - content.fromUtf16));

      const ambiguous = Array.from(text.matchAll(/[\\[\]]|&(?=(?:#\w+|\w+);)/g)).some(
        ({ index }) => {
          const at = index + content.fromUtf16;

          return (
            !escapesAt.has(index) &&
            !escapesAt.has(index - 1) &&
            !code.some((span) => span.fromUtf16 <= at && at < span.toUtf16)
          );
        },
      );

      if (href.success && !ambiguous) {
        return {
          kind: "link",
          range: outer,
          content,
          target: resolveNoteLink(context, href.output),
        };
      }

      return undefined;
    }
  }
}

type PfmParent = { kind: string; start: number; end: number };

function walk(cursor: Cursor, visit: (kind: string, cursor: Cursor, parent: PfmParent) => boolean) {
  const parent = { kind: kind_to_string(cursor.kind), start: cursor.start, end: cursor.end };

  if (!cursor.goto_first_child()) {
    return;
  }

  do {
    if (visit(kind_to_string(cursor.kind), cursor, parent)) {
      walk(cursor, visit);
    }
  } while (cursor.goto_next_sibling());

  cursor.goto_parent();
}

export function rawHtmlRanges(markdownLf: string, start: number) {
  const { nodes, source } = parse_markdown_svelte(markdownLf.slice(start));
  const html: SourceRange[] = [];

  walk(new Cursor(nodes, source), (kind, cursor) => {
    if (kind === "html" || kind === "html_comment") {
      html.push(range(start + cursor.start, start + cursor.end));

      return false;
    }

    return true;
  });

  return html;
}

export function projectPfm(markdownLf: string, context: NoteContext): PfmProjection {
  const protectedRanges = concealedRanges(markdownLf);
  const inline: InlineSpan[] = [];
  const blocks: BlockSpan[] = [];
  const directives: DirectiveSpan[] = [];
  const literal: SourceRange[] = [];
  const verbatim: SourceRange[] = [];
  const escapes: SourceRange[] = [];

  try {
    const masked = replaceRanges(
      markdownLf,
      protectedRanges.map((span) => ({
        span,
        replace: (text) => text.replace(/[^\n]/g, " "),
      })),
    );

    if (masked === undefined) {
      throw new Error("Overlapping protected PFM ranges");
    }

    const { nodes, source, errors } = parse_markdown_svelte(masked);

    if (errors.size) {
      throw new Error("Unreadable PFM source");
    }

    const listParents = new Map<number, number | null>();

    walk(new Cursor(nodes, source), (kind, cursor, parent) => {
      const outer = range(cursor.start, cursor.end);

      if (kind === "text" && escapedTextStart(cursor)) {
        escapes.push(range(cursor.start - 1, cursor.start));
      }

      if (
        kind === "code_fence" ||
        kind === "definition" ||
        kind === "table" ||
        kind === "thematic_break"
      ) {
        verbatim.push(outer);
      }

      if (literalKinds.has(kind)) {
        literal.push(outer);

        return false;
      }

      if (
        kind === "directive_container" ||
        kind === "directive_leaf" ||
        kind === "directive_inline"
      ) {
        const directive = readDirectiveSpan(cursor, kind, context);

        if (directive) {
          directives.push(directive);
        } else {
          const newline = source.indexOf("\n", cursor.start);
          const end = newline < 0 ? cursor.end : Math.min(newline, cursor.end);
          literal.push(range(cursor.start, end));
        }

        return true;
      }

      if (kind === "heading") {
        const content = range(cursor.value_start, cursor.value_end);
        blocks.push({ kind: "heading", range: outer, content, level: cursor.extra });
      }

      if (kind === "list") {
        listParents.set(cursor.start, parent.kind === "list_item" ? parent.start : null);
      }

      if (kind === "list_item" && parent.kind === "list") {
        const lineStart = source.lastIndexOf("\n", cursor.start - 1) + 1;

        const mark = /^([ \t]*)((?:[-+*]|\d+[.)])[ \t]+)/.exec(
          source.slice(cursor.start, cursor.end),
        );

        if (mark && /^[ \t]*$/.test(source.slice(lineStart, cursor.start))) {
          blocks.push({
            kind: "list-item",
            range: outer,
            marker: range(cursor.start + mark[1].length, cursor.start + mark[0].length),
            ordered: /^\d/.test(mark[2]),
            listFrom: parent.start,
            parentFrom: listParents.get(parent.start) ?? null,
          });
        }
      }

      const span = visibleInlines(cursor, kind, context, parent.end);

      if (span && !protectedRanges.some((item) => intersects(item, span.range))) {
        inline.push(span);
      }

      return true;
    });

    return {
      inline: inline.filter((span) => !literal.some((item) => intersects(item, span.range))),
      blocks,
      directives,
      protected: protectedRanges,
      literal,
      verbatim,
      escapes: escapes.filter((span) => !literal.some((item) => intersects(item, span))),
      failed: false,
    };
  } catch {
    return {
      inline: [],
      blocks: [],
      directives: [],
      protected: protectedRanges,
      literal: [],
      verbatim: [],
      escapes: [],
      failed: true,
    };
  }
}

type SourceReplacement = { span: SourceRange; replace: (value: string) => string };

function replaceRanges(source: string, replacements: readonly SourceReplacement[]) {
  let result = "";
  let offset = 0;

  for (const { span, replace } of replacements) {
    const { fromUtf16: from, toUtf16: to } = span;

    if (from < offset || from > to || to > source.length) {
      return undefined;
    }

    result += source.slice(offset, from) + replace(source.slice(from, to));
    offset = to;
  }

  return result + source.slice(offset);
}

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
      valid &&=
        safeKinds.has(kind) &&
        (!kind.startsWith("directive_") ||
          kind === "directive_label" ||
          !!readDirectiveSpan(cursor, kind, context));

      return valid;
    });

    return valid ? { kind: "pfm", safeSource } : fallback;
  } catch {
    return fallback;
  }
}
