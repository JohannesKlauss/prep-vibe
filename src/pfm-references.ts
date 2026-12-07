import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "./campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";
import { literalKinds, maskConcealedSource, parsePfmSyntax } from "./pfm";
import { readDirectiveSpan } from "./pfm-directives";
import { resolveNoteLink } from "./pfm-links";
import { protectPfm } from "./pfm-protection";
import {
  codeBlockRanges,
  inlineMarkdownLinks,
  referenceKey,
  type LinkDefinitions,
} from "./pfm-reference-links";
import { range, walk, type NoteContext, type SourceRange } from "./pfm-tree";

const destinationMeta = v.object({ href: v.string() });
const definitionMeta = v.object({ href: v.string(), label: v.string() });
const inlineContainers = new Set(["paragraph", "heading", "table_cell"]);
const literalNodes = new Set([...literalKinds, "code_fence", "directive_label"]);

type LocatedReference = { span: SourceRange; kind: ReferenceOccurrence["kind"] };

type Occurrences = Map<number, LocatedReference>;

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
  const definitions = new Map<string, LinkDefinitions[string]>();
  const containers: SourceRange[] = [];
  const literals: SourceRange[] = [];
  const occurrences: Occurrences = new Map();

  walk(syntax, (kind, cursor) => {
    const span = range(cursor.start, cursor.end);

    if (literalNodes.has(kind)) {
      literals.push(span);

      return false;
    }

    if (inlineContainers.has(kind)) containers.push(span);

    switch (kind) {
      case "definition": {
        const { label, href } = v.parse(definitionMeta, cursor.meta());
        const key = referenceKey(label);

        if (!definitions.has(key)) definitions.set(key, { href, title: "" });

        if (reaches(context, href, target)) {
          occurrences.set(cursor.start, { span, kind: "reference-definition" });
        }

        return false;
      }

      case "link": {
        const { href } = v.parse(destinationMeta, cursor.meta());

        if (reaches(context, href, target)) occurrences.set(cursor.start, { span, kind });

        return false;
      }

      case "directive_leaf": {
        if (embedReaches(cursor, context, target)) {
          occurrences.set(cursor.start, { span, kind: "embed" });
        }

        return false;
      }

      default:
        return true;
    }
  });

  return { occurrences, definitions: Object.fromEntries(definitions), containers, literals };
}

export function sourceReferences(source: string, context: NoteContext, target: NotePath) {
  const body = maskConcealedSource(source, protectPfm(source).ranges);
  const syntax = parsePfmSyntax(body, codeBlockRanges(body));

  const { occurrences, definitions, containers, literals } = collectRawReferences(
    syntax,
    context,
    target,
  );

  // PFM omits shortcut references. Recognize them within PFM inline blocks, preserving offsets.
  const readable = maskConcealedSource(syntax.source, literals);

  for (const { fromUtf16, toUtf16 } of containers) {
    for (const { span, destination } of inlineMarkdownLinks(
      readable.slice(fromUtf16, toUtf16),
      definitions,
    )) {
      if (!reaches(context, destination, target)) continue;

      const start = fromUtf16 + span.fromUtf16;

      if (!occurrences.has(start)) {
        occurrences.set(start, { span: range(start, fromUtf16 + span.toUtf16), kind: "link" });
      }
    }
  }

  return [...occurrences.values()].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);
}
