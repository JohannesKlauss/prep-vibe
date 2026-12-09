import { Text } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { NotePath, RangeEdit } from "../../workspace/campaign-workspace";
import {
  applyEndings,
  mayDecodeDifferently,
  offsetsAfterReopen,
  reopenedText,
  type SourceText,
} from "../../drafts/source-edits";
import { readPfmContent, type PfmContent } from "./pfm-content-regions";
import { meaningOf } from "./pfm-meaning";
import { pfmReferencesTo, type PfmDefinition, type PfmLink } from "./pfm-references";
import { intersects, range, replaceRanges, type NoteContext, type SourceRange } from "./pfm-tree";

function deleteRange(span: SourceRange): RangeEdit {
  return { ...span, insertLf: "", lineEndings: [] };
}

function orderedEdits(edits: RangeEdit[]) {
  return edits.sort((a, b) => a.fromUtf16 - b.fromUtf16);
}

function wrapperEdits({ range: outer, label }: PfmLink): RangeEdit[] {
  return label
    ? [
        deleteRange(range(outer.fromUtf16, label.fromUtf16)),
        deleteRange(range(label.toUtf16, outer.toUtf16)),
      ]
    : [];
}

function matchesMeaning(markdown: string, context: NoteContext, expected: string) {
  const after = readPfmContent(markdown, context);

  return Result.isSuccess(after) && meaningOf(markdown, after.value) === expected;
}

type UnlinkedMeaning = { staged: string; reopened: string };

function preservesReopenedMeaning(
  { source, context, reopen }: UnlinkDocument,
  changed: string,
  edits: readonly RangeEdit[],
  expected: UnlinkedMeaning,
) {
  if (!reopen) return true;

  const endings = applyEndings(reopen.lineEndings, Text.of(source.split("\n")), {
    changes: edits,
  });

  const reopened = reopenedText({
    markdownLf: changed,
    lineEndings: endings,
    hasBom: reopen.hasBom,
  });

  if (reopened === undefined) return false;

  if (reopened === changed && expected.reopened === expected.staged) return true;

  return matchesMeaning(reopened, context, expected.reopened);
}

function exposesByteOrderMarkWithoutProvenance(
  { source, reopen }: UnlinkDocument,
  changed: string,
) {
  if (reopen) return false;

  return changed.startsWith("\uFEFF") && !source.startsWith("\uFEFF");
}

function compareEdit(
  document: UnlinkDocument,
  edits: readonly RangeEdit[],
  expected: UnlinkedMeaning,
) {
  const changed = replaceRanges(
    document.source,
    edits.map((span) => ({ span, replace: () => span.insertLf })),
  );

  if (changed === undefined || exposesByteOrderMarkWithoutProvenance(document, changed))
    return false;

  return (
    matchesMeaning(changed, document.context, expected.staged) &&
    preservesReopenedMeaning(document, changed, edits, expected)
  );
}

function safeWrappers(
  source: string,
  edits: readonly RangeEdit[],
  protectedRanges: readonly SourceRange[],
) {
  return edits.every(
    (edit) =>
      !source.slice(edit.fromUtf16, edit.toUtf16).includes("\n") &&
      protectedRanges.every((hidden) => !intersects(hidden, edit)),
  );
}

export type PfmUnlinkPlan = {
  edits: readonly RangeEdit[];
  removedDefinitions: readonly PfmDefinition[];
};

export type UnlinkRequest = {
  links: readonly PfmLink[];
  definitions?: readonly PfmDefinition[];
  embeds?: readonly SourceRange[];
  propertyEdits?: readonly RangeEdit[];
};

function removableDefinitions(
  definitions: readonly PfmDefinition[],
  preservesMeaning: (entries: readonly PfmDefinition[]) => boolean,
) {
  if (!definitions.length || preservesMeaning(definitions)) return definitions;

  const accepted: PfmDefinition[] = [];

  // Keep the earliest effective definition when duplicates have the same meaning.
  for (const definition of [...definitions].reverse()) {
    accepted.push(definition);

    if (!preservesMeaning(accepted)) accepted.pop();
  }

  return accepted;
}

export type UnlinkReopen = Pick<SourceText, "lineEndings" | "hasBom"> & { target: NotePath };

export type UnlinkDocument = {
  source: string;
  content: PfmContent;
  context: NoteContext;
  protectedRanges: readonly SourceRange[];
  reopen?: UnlinkReopen;
};

type DecodedDocument = {
  markdown: string;
  content: PfmContent;
  offset: ReturnType<typeof offsetsAfterReopen>;
};

function decodeOriginal(document: UnlinkDocument, linkCount: number) {
  const { source, context, reopen } = document;

  if (!reopen) return Result.succeed(undefined);

  const authored = { markdownLf: source, lineEndings: reopen.lineEndings, hasBom: reopen.hasBom };

  if (!mayDecodeDifferently(authored)) return Result.succeed(undefined);

  const markdown = reopenedText(authored);

  if (markdown === source) return Result.succeed(undefined);

  if (markdown === undefined) return Result.fail("unsafe-reference" as const);

  return Result.pipe(
    readPfmContent(markdown, context),
    Result.map((content) => ({ markdown, content, offset: offsetsAfterReopen(authored) })),
    Result.andThrough((decoded) =>
      agreesOnTarget(document, decoded, linkCount)
        ? Result.succeed()
        : Result.fail("unsafe-reference" as const),
    ),
    Result.mapError(() => "unsafe-reference" as const),
  );
}

function linksByOpening(content: PfmContent) {
  const byStart = new Map<number, PfmLink>();

  for (const region of content.regions.values()) {
    if (region.kind === "link") byStart.set(region.range.fromUtf16, region);
  }

  return byStart;
}

function matchesReopenedLink(match: PfmLink, link: PfmLink, end: number) {
  const sameDestination = match.form === link.form && match.destination === link.destination;

  return match.label && match.range.toUtf16 === end && sameDestination;
}

function reopenedLinks({ content, offset }: DecodedDocument, links: readonly PfmLink[]) {
  const byStart = linksByOpening(content);
  const matches: PfmLink[] = [];

  for (const link of links) {
    const match = byStart.get(offset(link.range.fromUtf16));

    if (!match || !matchesReopenedLink(match, link, offset(link.range.toUtf16))) return;

    matches.push(match);
  }

  return matches;
}

function includesReopenedEmbeds(
  decoded: DecodedDocument,
  authored: readonly SourceRange[],
  reopened: readonly SourceRange[],
) {
  const { offset } = decoded;

  return reopened.every((span) =>
    authored.some(
      ({ fromUtf16, toUtf16 }) =>
        span.fromUtf16 === offset(fromUtf16) && span.toUtf16 === offset(toUtf16),
    ),
  );
}

function agreesOnTarget(document: UnlinkDocument, decoded: DecodedDocument, linkCount: number) {
  const { context, content, reopen } = document;

  if (!reopen) return true;

  const { target } = reopen;
  const actual = pfmReferencesTo(decoded.content.regions, context, target);
  const authored = pfmReferencesTo(content.regions, context, target);

  return (
    actual.links.length === linkCount &&
    includesReopenedEmbeds(decoded, authored.embeds, actual.embeds)
  );
}

function unlinkedMeaning(
  document: UnlinkDocument,
  { links, embeds = [] }: UnlinkRequest,
  decoded: DecodedDocument | undefined,
): UnlinkedMeaning | undefined {
  const staged = meaningOf(document.source, document.content, { links, embeds });

  if (!decoded) return { staged, reopened: staged };

  const matches = reopenedLinks(decoded, links);

  if (!matches) return;

  const target = document.reopen?.target;

  const reopenedEmbeds =
    embeds.length && target
      ? pfmReferencesTo(decoded.content.regions, document.context, target).embeds
      : [];

  return {
    staged,
    reopened: meaningOf(decoded.markdown, decoded.content, {
      links: matches,
      embeds: reopenedEmbeds,
    }),
  };
}

function definitionCandidates(document: UnlinkDocument, definitions: readonly PfmDefinition[]) {
  const authored = new Set(document.content.regions.values());

  return definitions.filter(
    (definition) =>
      authored.has(definition) &&
      document.protectedRanges.every((hidden) => !intersects(hidden, definition.range)),
  );
}

function validateWrappers(document: UnlinkDocument, links: readonly PfmLink[]) {
  const authored = new Set(document.content.regions.values());

  if (links.some((link) => !link.label || !authored.has(link))) {
    return Result.fail("unsafe-reference" as const);
  }

  const edits = orderedEdits(links.flatMap(wrapperEdits));

  return safeWrappers(document.source, edits, document.protectedRanges)
    ? Result.succeed(edits)
    : Result.fail("unsafe-reference" as const);
}

function embedEdits(document: UnlinkDocument, embeds: readonly SourceRange[]) {
  if (!embeds.length) return Result.succeed([]);

  const authored = new Set(
    [...document.content.regions.values()].flatMap((region) =>
      region.kind === "component" ? [region.block.range] : [],
    ),
  );

  return embeds.every(
    (embed) =>
      authored.has(embed) && document.protectedRanges.every((hidden) => !intersects(hidden, embed)),
  )
    ? Result.succeed(embeds.map(deleteRange))
    : Result.fail("unsafe-reference" as const);
}

function preserveBindings(
  document: UnlinkDocument,
  request: UnlinkRequest,
  required: readonly RangeEdit[],
  decoded: DecodedDocument | undefined,
) {
  const candidates = definitionCandidates(document, request.definitions ?? []);
  const unchanged = { edits: [], removedDefinitions: [] };

  if (!required.length && !candidates.length) {
    return Result.succeed(unchanged);
  }

  function editsFor(entries: readonly PfmDefinition[]) {
    return orderedEdits([...required, ...entries.map(({ range }) => deleteRange(range))]);
  }

  const expected = unlinkedMeaning(document, request, decoded);

  if (!expected) {
    return required.length ? Result.fail("unsafe-reference" as const) : Result.succeed(unchanged);
  }

  const preservesMeaning = (entries: readonly PfmDefinition[]) =>
    compareEdit(document, editsFor(entries), expected);

  if (required.length && !preservesMeaning([])) return Result.fail("unsafe-reference" as const);

  const removedDefinitions = removableDefinitions(candidates, preservesMeaning);

  return Result.succeed({ edits: editsFor(removedDefinitions), removedDefinitions });
}

export function planUnlink(
  document: UnlinkDocument,
  request: UnlinkRequest,
): Result.Result<PfmUnlinkPlan, "unsafe-reference"> {
  function finishPlan({
    wrappers,
    embeds,
  }: {
    wrappers: readonly RangeEdit[];
    embeds: readonly RangeEdit[];
  }) {
    const required = [...(request.propertyEdits ?? []), ...wrappers, ...embeds];

    return Result.pipe(
      decodeOriginal(document, request.links.length),
      Result.andThen((decoded) => preserveBindings(document, request, required, decoded)),
    );
  }

  return Result.pipe(
    Result.sequence({
      wrappers: validateWrappers(document, request.links),
      embeds: embedEdits(document, request.embeds ?? []),
    }),
    Result.andThen(finishPlan),
  );
}
