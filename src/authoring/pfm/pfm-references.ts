import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { ReferenceOccurrence } from "../../campaign/deletion/note-deletion-contract";
import { literalKinds, maskConcealedSource, parsePfmSyntax, PfmSourceError } from "./pfm-syntax";
import { readDirectiveSpan } from "./pfm-directives";
import { resolveNoteLink } from "../note-links/note-destination";
import { protectPfm } from "./pfm-protection";
import {
  inlineMarkdownLinks,
  markdownBlocks,
  markdownHref,
  multilineMarkdownLinks,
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

type LocatedDefinition = ReturnType<typeof markdownBlocks>["definitions"][number] & {
  rawHref?: string;
};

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
  const definitions = new Map<number, LocatedDefinition>();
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
          rawHref: href,
          span,
        });

        return false;
      }

      case "link": {
        const parsed = v.safeParse(destinationMeta, cursor.meta());

        if (parsed.success) {
          const { href } = parsed.output;
          links.push({ span, destination: href }, { span, destination: markdownHref(href) });
        }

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

function markdownOutline(source: string, ranges: readonly SourceRange[]) {
  // Hide literal text without turning prose after a protected inline comment into indented code.
  return replaceRanges(
    source,
    ranges.map((span) => ({
      span,
      replace: (text) => {
        const startsLine = span.fromUtf16 === 0 || source[span.fromUtf16 - 1] === "\n";

        const endsLine =
          source[span.toUtf16] === "\n" || text.endsWith("\n") || span.toUtf16 === source.length;

        return text.replace(/[^\n]/g, startsLine && endsLine ? " " : ".");
      },
    })),
  );
}

type RawReferences = ReturnType<typeof collectRawReferences>;

function mergeDefinitions(
  raw: RawReferences,
  definitions: ReturnType<typeof markdownBlocks>["definitions"],
) {
  for (const definition of definitions) {
    if (!raw.literals.some((literal) => intersects(literal, definition.span))) {
      const start = definition.span.fromUtf16;
      raw.definitions.set(start, { ...raw.definitions.get(start), ...definition });
    }
  }

  return [...raw.definitions.values()].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);
}

function definitionTable(definitions: ReturnType<typeof mergeDefinitions>) {
  // The first definition for a label takes precedence.
  return Object.fromEntries([...definitions].reverse().map(({ key, value }) => [key, value]));
}

function collectInlineLinks(
  raw: RawReferences,
  source: string,
  definitions: ReturnType<typeof definitionTable>,
  multiline: ReturnType<typeof markdownBlocks>["multiline"],
) {
  // CommonMark recognizes forms PFM leaves unprojected, including shortcuts and
  // definitions nested in quotes or lists. Keep PFM locations for authored PFM syntax.
  const links = [...raw.links];

  for (const { fromUtf16, toUtf16 } of raw.containers) {
    for (const { span, destination } of inlineMarkdownLinks(
      source.slice(fromUtf16, toUtf16),
      definitions,
    )) {
      links.push({
        span: range(fromUtf16 + span.fromUtf16, fromUtf16 + span.toUtf16),
        destination,
      });
    }
  }

  for (const lines of multiline) {
    links.push(...multilineMarkdownLinks(lines, source, definitions));
  }

  return links;
}

function locateReferences(
  embeds: readonly LocatedReference[],
  definitions: ReturnType<typeof mergeDefinitions>,
  links: readonly LocatedLink[],
  reachesTarget: (destination: string) => boolean,
) {
  const definitionRanges = definitions.map(({ span }) => span);
  const occurrences = [...embeds];

  for (const { span, value, rawHref = value.href } of definitions) {
    if ([value.href, rawHref].some(reachesTarget)) {
      occurrences.push({ span, kind: "reference-definition" });
    }
  }

  const inlineByStart = new Map<number, LocatedReference>();

  for (const { span, destination } of links) {
    if (!reachesTarget(destination)) continue;

    if (definitionRanges.some((definition) => intersects(definition, span))) continue;
    inlineByStart.set(span.fromUtf16, { span, kind: "link" });
  }

  return [...occurrences, ...inlineByStart.values()].sort(
    (a, b) => a.span.fromUtf16 - b.span.fromUtf16,
  );
}

export function sourceReferences(
  source: string,
  context: NoteContext,
  target: NotePath,
): Result.Result<LocatedReference[], PfmSourceError> {
  try {
    const protectedRanges = protectPfm(source).ranges;
    const body = maskConcealedSource(source, protectedRanges);

    if (Result.isFailure(body)) return body;

    const blocks = markdownBlocks(markdownOutline(source, protectedRanges) ?? body.value);
    const syntax = parsePfmSyntax(body.value, blocks.code);

    if (Result.isFailure(syntax)) return syntax;

    const raw = collectRawReferences(syntax.value, context, target);
    const definitions = mergeDefinitions(raw, blocks.definitions);

    const ignored = [...raw.literals, ...definitions.map(({ span }) => span)].sort(
      (a, b) => a.fromUtf16 - b.fromUtf16,
    );

    return Result.pipe(
      maskConcealedSource(syntax.value.source, ignored),
      Result.map((readable) => {
        const links = collectInlineLinks(
          raw,
          readable,
          definitionTable(definitions),
          blocks.multiline,
        );

        return locateReferences(raw.embeds, definitions, links, (href) =>
          reaches(context, href, target),
        );
      }),
    );
  } catch (cause) {
    return Result.fail(new PfmSourceError({ reason: "unreadable-source", cause }));
  }
}
