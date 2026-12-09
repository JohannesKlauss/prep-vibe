import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import * as v from "valibot";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { ReferenceOccurrence } from "../../campaign/deletion/note-deletion-contract";
import { literalKinds, maskConcealedSource, parsePfmSyntax, PfmSourceError } from "./pfm-syntax";
import { readDirectiveSpan } from "./pfm-directives";
import { resolveNoteLink } from "../note-links/note-destination";
import { protectPfm } from "./pfm-protection";
import { detectNoteFormat } from "./note-protection";
import { referenceReader } from "./pfm-reference-reader";
import {
  inlineMarkdownLinks,
  linkForm,
  markdownBlocks,
  markdownHref,
  multilineMarkdownLinks,
  type LinkDefinitions,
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
const inlineContainers = new Set(["paragraph", "heading", "table_cell"]);
const literalNodes = new Set([...literalKinds, "code_fence", "directive_label"]);

type LocatedReference = {
  span: SourceRange;
  kind: ReferenceOccurrence["kind"];
  label?: SourceRange;
};

type LocatedDefinition = { span: SourceRange; destination: string };

type RawLinkSyntax =
  | { form: "shortcut"; label?: undefined }
  | { form: "reference" | "inline"; label: SourceRange };

type ReaderBindingError = { kind: "reader-binding-mismatch" };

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

function rawLinkSyntax(cursor: Cursor): RawLinkSyntax {
  const { start, source, value_start: from, value_end: to } = cursor;

  if (from !== start + 1 || source[start] !== "[") return { form: "shortcut" };
  const form = linkForm(source.slice(to + 1, cursor.end));

  return form === "shortcut" ? { form } : { form, label: range(from, to) };
}

function authoredLink(cursor: Cursor, span: SourceRange, syntax: RawLinkSyntax) {
  const parsed = v.safeParse(destinationMeta, cursor.meta());

  if (parsed.success) return { span, destination: parsed.output.href, ...syntax };
}

function linkMarkupRanges(span: SourceRange, label?: SourceRange) {
  return label
    ? [range(span.fromUtf16, label.fromUtf16), range(label.toUtf16, span.toUtf16)]
    : [range(span.fromUtf16, span.fromUtf16 + 1)];
}

function recordRawLink(
  cursor: Cursor,
  span: SourceRange,
  links: LocatedLink[],
  referenceMarkup: SourceRange[],
) {
  const syntax = rawLinkSyntax(cursor);

  if (syntax.form === "reference") {
    referenceMarkup.push(...linkMarkupRanges(span, syntax.label));
  }

  const link = authoredLink(cursor, span, syntax);

  if (link) links.push(link);
}

function collectRawReferences(syntax: Cursor, context: NoteContext, target: NotePath) {
  const definitions: LocatedDefinition[] = [];
  const containers: SourceRange[] = [];
  const literals: SourceRange[] = [];
  const embeds: LocatedReference[] = [];
  const links: LocatedLink[] = [];
  const referenceMarkup: SourceRange[] = [];

  walk(syntax, (kind, cursor) => {
    const span = range(cursor.start, cursor.end);

    if (literalNodes.has(kind)) {
      literals.push(span);

      return false;
    }

    switch (kind) {
      case "definition": {
        const { href } = v.parse(destinationMeta, cursor.meta());
        definitions.push({ span, destination: href });

        return false;
      }

      case "link": {
        recordRawLink(cursor, span, links, referenceMarkup);

        return true;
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

  return { embeds, links, definitions, containers, literals, referenceMarkup };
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

type MarkdownBlocks = ReturnType<typeof markdownBlocks>;

type BacklinkTarget = { context: NoteContext; target: NotePath };

type DisplayedBacklinks = { reference: SourceRange[]; inline: SourceRange[] };

function collectInlineLinks(
  raw: RawReferences,
  source: string,
  definitions: LinkDefinitions,
  multiline: MarkdownBlocks["multiline"],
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

function locateLinks(
  links: readonly LocatedLink[],
  ignored: readonly SourceRange[],
  reachesTarget: (destination: string) => boolean,
) {
  const inlineByStart = new Map<number, LocatedReference>();

  for (const { span, destination, label, form } of links) {
    if (!reachesTarget(destination)) continue;

    if (ignored.some((range) => intersects(range, span))) continue;

    const kind = form === "reference" ? "reference-link" : "link";
    inlineByStart.set(span.fromUtf16, { span, kind, label });
  }

  return [...inlineByStart.values()];
}

function orderedOccurrences(occurrences: LocatedReference[]) {
  return occurrences.sort((a, b) => a.span.fromUtf16 - b.span.fromUtf16);
}

function joinRanges(ranges: SourceRange[]) {
  const sorted = ranges.sort((a, b) => a.fromUtf16 - b.fromUtf16);
  const joined: SourceRange[] = [];

  for (const span of sorted) {
    const previous = joined.at(-1);

    if (previous && intersects(previous, span)) {
      joined[joined.length - 1] = range(
        previous.fromUtf16,
        Math.max(previous.toUtf16, span.toUtf16),
      );
    } else {
      joined.push(span);
    }
  }

  return joined;
}

function markdownOccurrences(
  raw: RawReferences,
  blocks: MarkdownBlocks,
  { source, displayed }: { source: string; displayed: DisplayedBacklinks },
  { context, target }: BacklinkTarget,
) {
  const literal = [
    ...raw.literals,
    ...raw.definitions.map(({ span }) => span),
    ...blocks.definitions,
    ...blocks.fences,
  ];

  const ignored = joinRanges([...literal, ...blocks.html]);
  const htmlLinks = confirmedHtmlLinks(raw.links, blocks.html, displayed.inline);
  const reachesTarget = (href: string) => reaches(context, href, target);

  return Result.pipe(
    maskConcealedSource(source, ignored),
    Result.map((readable) => {
      const links = collectInlineLinks(raw, readable, blocks.references, blocks.multiline).filter(
        ({ form }) => form !== "reference",
      );

      const occurrences = [
        ...raw.embeds,
        ...locateLinks(links, ignored, reachesTarget),
        ...locateLinks(htmlLinks, literal, reachesTarget),
      ];

      return protectAlternateDestinations(occurrences, links, context);
    }),
  );
}

function confirmedHtmlLinks(
  authored: readonly LocatedLink[],
  html: readonly SourceRange[],
  displayed: readonly SourceRange[],
) {
  if (!html.length) return [];

  const ends = new Map(displayed.map(({ fromUtf16, toUtf16 }) => [fromUtf16, toUtf16]));

  // CommonMark can swallow live PFM text after an unclosed tag. The exception
  // requires the same inline link in the authored source and the actual reader.
  return authored.filter(
    ({ span, form }) =>
      form === "inline" &&
      ends.get(span.fromUtf16) === span.toUtf16 &&
      html.some((block) => intersects(block, span)),
  );
}

function supplementalOccurrences(occurrences: readonly LocatedReference[], raw: RawReferences) {
  return occurrences.filter(({ span, label }) => {
    if (raw.definitions.some((definition) => intersects(definition.span, span))) return false;

    return linkMarkupRanges(span, label).every((wrapper) =>
      raw.referenceMarkup.every((reference) => !intersects(reference, wrapper)),
    );
  });
}

function referenceDefinitions(
  definitions: readonly LocatedDefinition[],
  literal: readonly SourceRange[],
  { context, target }: BacklinkTarget,
) {
  return definitions.flatMap(({ span, destination }): LocatedReference[] =>
    reaches(context, destination, target) && literal.every((block) => !intersects(block, span))
      ? [{ span, kind: "reference-definition" }]
      : [],
  );
}

function readerBacklinkRanges(source: string, { context, target }: BacklinkTarget) {
  const ranges: DisplayedBacklinks = { reference: [], inline: [] };

  if (!source.includes("[")) return Result.succeed(ranges);

  return Result.pipe(
    referenceReader(source, context),
    Result.map((reader) => {
      if (reader.kind === "literal") return ranges;

      walk(reader.tree, (kind, cursor) => {
        if (kind !== "link") return true;

        const { form } = rawLinkSyntax(cursor);

        if (form === "shortcut") return true;

        const parsed = v.safeParse(destinationMeta, cursor.meta());

        if (parsed.success && reaches(context, parsed.output.href, target)) {
          ranges[form].push(reader.toSource(range(cursor.start, cursor.end)));
        }

        return true;
      });

      return ranges;
    }),
  );
}

function sameReferenceRanges(
  authored: readonly LocatedReference[],
  displayed: readonly SourceRange[],
) {
  const displayedEnds = new Map(displayed.map(({ fromUtf16, toUtf16 }) => [fromUtf16, toUtf16]));

  return (
    authored.length === displayed.length &&
    authored.every(({ span }) => displayedEnds.get(span.fromUtf16) === span.toUtf16)
  );
}

function verifiedReferenceLinks(
  raw: RawReferences,
  literal: readonly SourceRange[],
  backlink: BacklinkTarget,
  displayed: readonly SourceRange[],
) {
  const { context, target } = backlink;
  const reachesTarget = (href: string) => reaches(context, href, target);
  const explicit = raw.links.filter(({ form }) => form === "reference");
  const authored = locateLinks(explicit, literal, reachesTarget);

  return sameReferenceRanges(authored, displayed)
    ? Result.succeed(authored)
    : Result.fail<ReaderBindingError>({ kind: "reader-binding-mismatch" });
}

type SourceOutline = {
  source: string;
  masked: string;
  blocks: MarkdownBlocks;
  marked: boolean;
};

function gatherOccurrences(
  supplemental: RawReferences,
  authored: RawReferences,
  { source, masked, blocks, marked }: SourceOutline,
  backlink: BacklinkTarget,
) {
  const definitionLiterals = marked ? blocks.fences : blocks.literal;
  const literalUses = marked ? definitionLiterals : [...definitionLiterals, ...blocks.code];

  return Result.pipe(
    readerBacklinkRanges(source, backlink),
    Result.andThen((displayed) =>
      Result.pipe(
        verifiedReferenceLinks(authored, literalUses, backlink, displayed.reference),
        Result.andThen((references) =>
          Result.pipe(
            markdownOccurrences(supplemental, blocks, { source: masked, displayed }, backlink),
            Result.map((earlier) =>
              orderedOccurrences([
                ...references,
                ...referenceDefinitions(authored.definitions, definitionLiterals, backlink),
                ...supplementalOccurrences(earlier, authored),
              ]),
            ),
          ),
        ),
      ),
    ),
  );
}

export function sourceReferences(
  source: string,
  context: NoteContext,
  target: NotePath,
): Result.Result<LocatedReference[], PfmSourceError | ReaderBindingError> {
  try {
    const protectedRanges = protectPfm(source).ranges;
    const body = maskConcealedSource(source, protectedRanges);

    if (Result.isFailure(body)) return body;

    const blocks = markdownBlocks(markdownOutline(source, protectedRanges) ?? body.value);
    const marked = detectNoteFormat(source) === "marked-pfm";
    const supplementalMask = marked ? blocks.fences : blocks.code;
    const syntax = parsePfmSyntax(body.value, supplementalMask);

    if (Result.isFailure(syntax)) return syntax;

    const markdown = collectRawReferences(syntax.value, context, target);
    const backlink = { context, target };

    // The editor's raw parser can bind definitions in CommonMark's indented code blocks.
    const raw = supplementalMask.length
      ? Result.pipe(
          parsePfmSyntax(body.value, []),
          Result.map((tree) => collectRawReferences(tree, context, target)),
        )
      : Result.succeed(markdown);

    return Result.pipe(
      raw,
      Result.andThen((references) =>
        gatherOccurrences(
          markdown,
          references,
          { source, masked: syntax.value.source, blocks, marked },
          backlink,
        ),
      ),
    );
  } catch (cause) {
    return Result.fail(new PfmSourceError({ reason: "unreadable-source", cause }));
  }
}
