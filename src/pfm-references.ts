import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "./campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";
import { literalKinds, maskConcealedSource, parsePfmSyntax } from "./pfm";
import { readDirectiveSpan } from "./pfm-directives";
import { resolveNoteLink } from "./pfm-links";
import { protectPfm } from "./pfm-protection";
import {
  inlineMarkdownLinks,
  markdownBlocks,
  markdownHref,
  referenceKey,
} from "./pfm-reference-links";
import {
  intersects,
  range,
  replaceRanges,
  walk,
  type NoteContext,
  type SourceRange,
} from "./pfm-tree";

const destinationMeta = v.object({ href: v.string() });
const definitionMeta = v.object({ href: v.string(), label: v.string() });
const inlineContainers = new Set(["paragraph", "heading", "table_cell"]);
const literalNodes = new Set([...literalKinds, "code_fence", "directive_label"]);

type LocatedReference = { span: SourceRange; kind: ReferenceOccurrence["kind"] };

type LocatedLink = { span: SourceRange; destination: string };

function reaches(context: NoteContext, destination: string, target: NotePath) {
  const link = resolveNoteLink(context, destination);

  return link.kind === "campaign-note" && link.path === target;
}

function embedReaches(cursor: Cursor, context: NoteContext, target: NotePath) {
  const value = readDirectiveSpan(cursor, "directive_leaf", context)?.value;

  switch (value?.kind) {
    case "note-embed":
      return reaches(context, value.embed.destination, target);
    case "npc-stat-block":
      return value.note.kind === "campaign-note" && value.note.path === target;
    default:
      return false;
  }
}

function collectRawReferences(syntax: Cursor, context: NoteContext, target: NotePath) {
  const definitions = new Map<number, ReturnType<typeof markdownBlocks>["definitions"][number]>();
  const containers: SourceRange[] = [];
  const literals: SourceRange[] = [];
  const embeds: LocatedReference[] = [];
  const links: LocatedLink[] = [];

  walk(syntax, (kind, cursor) => {
    const span = range(cursor.start, cursor.end);

    if (literalNodes.has(kind)) {
      literals.push(span);

      return false;
    }

    switch (kind) {
      case "definition": {
        const { label, href } = v.parse(definitionMeta, cursor.meta());
        definitions.set(cursor.start, {
          key: referenceKey(label),
          value: { href: markdownHref(href), title: "" },
          span,
        });

        return false;
      }

      case "link": {
        const parsed = v.safeParse(destinationMeta, cursor.meta());

        if (parsed.success) links.push({ span, destination: markdownHref(parsed.output.href) });

        return false;
      }

      case "directive_leaf": {
        if (embedReaches(cursor, context, target)) embeds.push({ span, kind: "embed" });

        return false;
      }

      default:
        if (inlineContainers.has(kind)) containers.push(span);

        return true;
    }
  });

  return { embeds, links, definitions, containers, literals };
}

export function sourceReferences(source: string, context: NoteContext, target: NotePath) {
  const protectedRanges = protectPfm(source).ranges;
  const body = maskConcealedSource(source, protectedRanges);

  // Hide literal text from Markdown's block scan without turning the prose
  // after an inline comment into an artificial indented code block.
  const outline = replaceRanges(
    source,
    protectedRanges.map((span) => ({
      span,
      replace: (text) => {
        const wholeLine = span.fromUtf16 === 0 || source[span.fromUtf16 - 1] === "\n";

        const throughEnd =
          source[span.toUtf16] === "\n" || text.endsWith("\n") || span.toUtf16 === source.length;

        const mask = wholeLine && throughEnd ? " " : ".";

        return text.replace(/[^\n]/g, mask);
      },
    })),
  );

  const blocks = markdownBlocks(outline ?? body);
  const syntax = parsePfmSyntax(body, blocks.code);
  const raw = collectRawReferences(syntax, context, target);

  for (const definition of blocks.definitions) {
    if (!raw.literals.some((literal) => intersects(literal, definition.span))) {
      raw.definitions.set(definition.span.fromUtf16, definition);
    }
  }

  const references = new Map<string, { href: string; title: string }>();

  const occurrences = new Map<number, LocatedReference>(
    raw.embeds.map((item) => [item.span.fromUtf16, item]),
  );

  for (const [start, { key, value, span }] of [...raw.definitions].sort(([a], [b]) => a - b)) {
    if (!references.has(key)) references.set(key, value);

    if (reaches(context, value.href, target)) {
      occurrences.set(start, { span, kind: "reference-definition" });
    }
  }

  // CommonMark recognizes forms PFM leaves unprojected, including shortcut
  // references and definitions nested in quotes or lists. Keep PFM locations as
  // a fallback for syntax in authored directives.
  const definitionRanges = Array.from(raw.definitions.values(), ({ span }) => span);

  const readable = maskConcealedSource(
    syntax.source,
    [...raw.literals, ...definitionRanges].sort((a, b) => a.fromUtf16 - b.fromUtf16),
  );

  const definitions = Object.fromEntries(references);
  const inlineByStart = new Map(raw.links.map((item) => [item.span.fromUtf16, item]));

  for (const { fromUtf16, toUtf16 } of raw.containers) {
    for (const { span, destination } of inlineMarkdownLinks(
      readable.slice(fromUtf16, toUtf16),
      definitions,
    )) {
      const start = fromUtf16 + span.fromUtf16;
      inlineByStart.set(start, { span: range(start, fromUtf16 + span.toUtf16), destination });
    }
  }

  for (const [start, { span, destination }] of inlineByStart) {
    if (!occurrences.has(start) && reaches(context, destination, target)) {
      occurrences.set(start, { span, kind: "link" });
    }
  }

  return [...occurrences.values()].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);
}
