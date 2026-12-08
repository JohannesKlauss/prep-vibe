import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "./campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";
import { literalKinds, maskConcealedSource, parsePfmSyntax } from "./pfm";
import { readDirectiveSpan } from "./pfm-directives";
import { readInlineMarkup, recordInlineMarkup, type InlineMarkup } from "./pfm-link-label";
import { resolveNoteLink } from "./pfm-links";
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
const literalNodes = new Set([...literalKinds, "code_fence", "directive_label", "image"]);

type LocatedReference = {
  span: SourceRange;
  kind: ReferenceOccurrence["kind"];
  label?: SourceRange;
};

type LocatedLink = {
  span: SourceRange;
  destination: string;
  label?: SourceRange;
  markup?: InlineMarkup[];
};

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

function rawLink(cursor: Cursor, span: SourceRange): LocatedLink | undefined {
  const parsed = v.safeParse(destinationMeta, cursor.meta());

  if (!parsed.success) return;

  const { value_start: start, value_end: end, source } = cursor;
  const label = source[end + 1] === "(" ? range(start, end) : undefined;

  return {
    span,
    destination: parsed.output.href,
    label,
    markup: label && readInlineMarkup(cursor),
  };
}

function collectRawReferences(syntax: Cursor, isEmbed: (cursor: Cursor) => boolean) {
  const definitions = new Map<number, LocatedDefinition>();
  const containers: (SourceRange & { tableCell: boolean })[] = [];
  const literals: SourceRange[] = [];
  const embeds: LocatedReference[] = [];
  const links: LocatedLink[] = [];
  const markup: InlineMarkup[] = [];

  walk(syntax, (kind, cursor, parent) => {
    const span = range(cursor.start, cursor.end);

    if (literalNodes.has(kind)) {
      literals.push(span);

      return false;
    }

    recordInlineMarkup(markup, { kind, cursor, parentEnd: parent.end });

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
        const link = rawLink(cursor, span);

        if (link) links.push(link);

        return false;
      }

      case "directive_leaf": {
        if (isEmbed(cursor)) embeds.push({ span, kind: "embed" });

        return false;
      }

      default:
        if (inlineContainers.has(kind))
          containers.push({ ...span, tableCell: kind === "table_cell" });

        return true;
    }
  });

  return { embeds, links, definitions, containers, literals, markup };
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
  const scans = [
    ...raw.containers.map(({ fromUtf16, toUtf16 }) =>
      inlineMarkdownLinks({
        text: source.slice(fromUtf16, toUtf16),
        references: definitions,
        fromUtf16,
      }),
    ),
    ...multiline.map((lines) => multilineMarkdownLinks(lines, source, definitions)),
  ];

  return {
    links: [
      ...raw.links.flatMap((link) => [
        link,
        { ...link, destination: markdownHref(link.destination) },
      ]),
      ...scans.flatMap(({ links }) => links),
    ],
    images: scans.flatMap(({ images }) => images),
  };
}

function coveredStart(span: SourceRange, ranges: readonly SourceRange[]) {
  return ranges.some(
    ({ fromUtf16, toUtf16 }) => fromUtf16 <= span.fromUtf16 && span.fromUtf16 < toUtf16,
  );
}

type LinkScan = {
  source: string;
  context: NoteContext;
  target: NotePath;
  ignored: readonly SourceRange[];
};

function linkIsLiteral(span: SourceRange, scan: Pick<LinkScan, "source" | "ignored">) {
  const text = scan.source.slice(span.fromUtf16, span.toUtf16);

  return coveredStart(span, scan.ignored) || /^\[\[[^\]\n]+\]\]/.test(text);
}

function labelForTarget(
  link: LocatedLink,
  authored: LocatedLink | undefined,
  scan: Pick<LinkScan, "context" | "target">,
) {
  if (!authored) return link.label;

  // Keep an ambiguous destination visible in preflight. PFM owns the destination when it resolves.
  const resolved = resolveNoteLink(scan.context, authored.destination);

  return resolved.kind === "campaign-note" && resolved.path !== scan.target
    ? undefined
    : link.label;
}

function matchingLinks(
  raw: RawReferences,
  links: readonly LocatedLink[],
  scan: Pick<LinkScan, "context" | "target">,
) {
  const byStart = new Map<number, LocatedReference>();
  const authored = new Map(raw.links.map((link) => [link.span.fromUtf16, link]));

  for (const link of links) {
    const { span, destination } = link;
    const start = span.fromUtf16;

    if (byStart.has(start) || !reaches(scan.context, destination, scan.target)) continue;

    byStart.set(start, {
      span,
      kind: "link",
      label: labelForTarget(link, authored.get(start), scan),
    });
  }

  return byStart.values();
}

function scanSource(source: string, isEmbed: (cursor: Cursor) => boolean) {
  const protectedRanges = protectPfm(source).ranges;
  const body = maskConcealedSource(source, protectedRanges);
  const blocks = markdownBlocks(markdownOutline(source, protectedRanges) ?? body);
  const syntax = parsePfmSyntax(body, blocks.code);
  const raw = collectRawReferences(syntax, isEmbed);
  const definitions = mergeDefinitions(raw, blocks.definitions);
  const definitionRanges = definitions.map(({ span }) => span);
  const ignored = [...raw.literals, ...definitionRanges].sort((a, b) => a.fromUtf16 - b.fromUtf16);
  const readable = maskConcealedSource(syntax.source, ignored);

  const { links, images } = collectInlineLinks(
    raw,
    readable,
    definitionTable(definitions),
    blocks.multiline,
  );

  const excluded = [...ignored, ...images];
  const navigable = links.filter(({ span }) => !linkIsLiteral(span, { ignored: excluded, source }));

  return { raw, definitions, body, protectedRanges, navigable };
}

export function inlineLinkSpans(source: string) {
  return scanSource(source, () => false).navigable.flatMap(({ span, label }) =>
    label ? [span] : [],
  );
}

export function sourceReferences(source: string, context: NoteContext, target: NotePath) {
  const { raw, definitions, body, protectedRanges, navigable } = scanSource(source, (cursor) =>
    embedReaches(cursor, context, target),
  );

  const occurrences = [...raw.embeds];

  for (const { span, value, rawHref = value.href } of definitions) {
    if ([value.href, rawHref].some((href) => reaches(context, href, target))) {
      occurrences.push({ span, kind: "reference-definition" });
    }
  }

  const referencesFound = [
    ...occurrences,
    ...matchingLinks(raw, navigable, { context, target }),
  ].sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);

  return {
    references: referencesFound,
    markup: raw.markup,
    labels: new Map<number, InlineMarkup[]>(
      raw.links.flatMap(({ label, markup }) =>
        label && markup ? [[label.fromUtf16, markup]] : [],
      ),
    ),
    concealed: protectedRanges,
    body,
    linkStarts: new Set(navigable.map(({ span }) => span.fromUtf16)),
    tablePipes: new Set(
      raw.containers.flatMap(({ fromUtf16, toUtf16, tableCell }) =>
        tableCell ? [fromUtf16 - 1, toUtf16] : [],
      ),
    ),
  };
}
