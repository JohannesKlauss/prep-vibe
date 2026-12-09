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
  linkForm,
  markdownBlocks,
  markdownHref,
  multilineMarkdownLinks,
  referenceKey,
  type LocatedLink,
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

type LocatedReference = {
  span: SourceRange;
  kind: ReferenceOccurrence["kind"];
  label?: SourceRange;
};

type LocatedDefinition = ReturnType<typeof markdownBlocks>["definitions"][number] & {
  rawHref?: string;
};

function campaignDestination(context: NoteContext, destination: string) {
  const link = resolveNoteLink(context, destination);

  return link.kind === "campaign-note" ? link.path : undefined;
}

function reaches(context: NoteContext, destination: string, target: NotePath) {
  return campaignDestination(context, destination) === target;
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

function rawLinkSyntax(cursor: Cursor): Pick<LocatedLink, "form" | "label"> {
  const { start, source, value_start: from, value_end: to } = cursor;

  if (from !== start + 1 || source[start] !== "[") return { form: "shortcut" };
  const form = linkForm(source.slice(to + 1, cursor.end));

  return { form, label: form === "shortcut" ? undefined : range(from, to) };
}

function rawLink(cursor: Cursor, span: SourceRange): LocatedLink | undefined {
  const parsed = v.safeParse(destinationMeta, cursor.meta());

  if (parsed.success) return { span, destination: parsed.output.href, ...rawLinkSyntax(cursor) };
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
        const found = rawLink(cursor, span);

        if (found) links.push(found);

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
  const links = raw.links.flatMap((link) => [
    link,
    { ...link, destination: markdownHref(link.destination) },
  ]);

  for (const { fromUtf16, toUtf16 } of raw.containers) {
    for (const { span, label, ...link } of inlineMarkdownLinks(
      source.slice(fromUtf16, toUtf16),
      definitions,
    )) {
      links.push({
        ...link,
        span: range(fromUtf16 + span.fromUtf16, fromUtf16 + span.toUtf16),
        label: label && range(fromUtf16 + label.fromUtf16, fromUtf16 + label.toUtf16),
      });
    }
  }

  for (const lines of multiline) {
    links.push(...multilineMarkdownLinks(lines, source, definitions));
  }

  return links;
}

function protectAlternateDestinations(
  occurrences: readonly LocatedReference[],
  links: readonly LocatedLink[],
  context: NoteContext,
) {
  const resolved = new Map<number, NotePath>();
  const alternate = new Set<number>();

  for (const { span, destination } of links) {
    const path = campaignDestination(context, destination);

    if (!path) continue;

    const previous = resolved.get(span.fromUtf16);

    if (previous && previous !== path) alternate.add(span.fromUtf16);

    resolved.set(span.fromUtf16, path);
  }

  return occurrences.map((occurrence) =>
    alternate.has(occurrence.span.fromUtf16) ? { ...occurrence, label: undefined } : occurrence,
  );
}

function definitionReaches(definition: LocatedDefinition, context: NoteContext, target: NotePath) {
  const { value, rawHref = value.href } = definition;
  const raw = campaignDestination(context, rawHref);
  const normalized = campaignDestination(context, value.href);

  if (raw === target) return normalized === undefined || normalized === target;

  return raw === undefined && normalized === target;
}

function locateLinks(
  links: readonly LocatedLink[],
  definitions: readonly LocatedDefinition[],
  reachesTarget: (destination: string) => boolean,
) {
  const definitionRanges = definitions.map(({ span }) => span);
  const inlineByStart = new Map<number, LocatedReference>();

  for (const { span, destination, label, form } of links) {
    if (!reachesTarget(destination)) continue;

    if (definitionRanges.some((definition) => intersects(definition, span))) continue;

    const kind = form === "reference" ? "reference-link" : "link";
    inlineByStart.set(span.fromUtf16, { span, kind, label });
  }

  return [...inlineByStart.values()];
}

function locateDefinitions(
  definitions: readonly LocatedDefinition[],
  context: NoteContext,
  target: NotePath,
) {
  return definitions.flatMap((definition): LocatedReference[] =>
    definitionReaches(definition, context, target)
      ? [{ span: definition.span, kind: "reference-definition" }]
      : [],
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

        const occurrences = [
          ...raw.embeds,
          ...locateDefinitions(definitions, context, target),
          ...locateLinks(links, definitions, (href) => reaches(context, href, target)),
        ].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);

        return protectAlternateDestinations(occurrences, links, context);
      }),
    );
  } catch (cause) {
    return Result.fail(new PfmSourceError({ reason: "unreadable-source", cause }));
  }
}
