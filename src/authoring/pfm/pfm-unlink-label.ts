import { Text } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { LineEnding, RangeEdit } from "../../workspace/campaign-workspace";
import {
  applyEndings,
  offsetsAfterReopen,
  reopenedText,
  type SourceText,
} from "../../drafts/source-edits";
import { readPfmContent, type PfmContent } from "./pfm-content-regions";
import { meaningOf } from "./pfm-meaning";
import type { PfmDefinition, PfmLink } from "./pfm-references";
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
  { source, context, lineEndings }: UnlinkDocument,
  changed: string,
  edits: readonly RangeEdit[],
  expected: UnlinkedMeaning,
) {
  if (!lineEndings) return true;

  const endings = applyEndings(lineEndings, Text.of(source.split("\n")), { changes: edits });
  const reopened = reopenedText({ markdownLf: changed, lineEndings: endings });

  if (reopened === undefined) return false;

  if (reopened === changed && expected.reopened === expected.staged) return true;

  return matchesMeaning(reopened, context, expected.reopened);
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

  return (
    changed !== undefined &&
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

type UnlinkRequest = {
  links: readonly PfmLink[];
  definitions: readonly PfmDefinition[];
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

export type UnlinkDocument = {
  source: string;
  content: PfmContent;
  context: NoteContext;
  protectedRanges: readonly SourceRange[];
  lineEndings?: readonly LineEnding[];
};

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

function reopenedLinks(content: PfmContent, authored: SourceText, links: readonly PfmLink[]) {
  const offset = offsetsAfterReopen(authored);
  const byStart = linksByOpening(content);
  const matches: PfmLink[] = [];

  for (const link of links) {
    const match = byStart.get(offset(link.range.fromUtf16));

    if (!match || !matchesReopenedLink(match, link, offset(link.range.toUtf16))) return;

    matches.push(match);
  }

  return matches;
}

function unlinkedMeaning(
  { source, content, context, lineEndings }: UnlinkDocument,
  links: readonly PfmLink[],
): UnlinkedMeaning | undefined {
  const staged = meaningOf(source, content, links);

  if (!lineEndings) return { staged, reopened: staged };

  const authored = { markdownLf: source, lineEndings };
  const reopened = reopenedText(authored);

  if (reopened === undefined) return;

  if (reopened === source) return { staged, reopened: staged };

  const parsed = readPfmContent(reopened, context);

  if (Result.isFailure(parsed)) return;

  const matches = reopenedLinks(parsed.value, authored, links);

  if (matches) return { staged, reopened: meaningOf(reopened, parsed.value, matches) };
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

function preserveBindings(
  document: UnlinkDocument,
  { links, definitions }: UnlinkRequest,
  wrappers: readonly RangeEdit[],
) {
  const candidates = definitionCandidates(document, definitions);
  const unchanged = { edits: [], removedDefinitions: [] };

  if (!wrappers.length && !candidates.length) {
    return Result.succeed(unchanged);
  }

  function editsFor(entries: readonly PfmDefinition[]) {
    return orderedEdits([...wrappers, ...entries.map(({ range }) => deleteRange(range))]);
  }

  const expected = unlinkedMeaning(document, links);

  if (!expected) {
    return wrappers.length ? Result.fail("unsafe-reference" as const) : Result.succeed(unchanged);
  }

  const preservesMeaning = (entries: readonly PfmDefinition[]) =>
    compareEdit(document, editsFor(entries), expected);

  if (wrappers.length && !preservesMeaning([])) return Result.fail("unsafe-reference" as const);

  const removedDefinitions = removableDefinitions(candidates, preservesMeaning);

  return Result.succeed({ edits: editsFor(removedDefinitions), removedDefinitions });
}

export function planUnlink(
  document: UnlinkDocument,
  request: UnlinkRequest,
): Result.Result<PfmUnlinkPlan, "unsafe-reference"> {
  return Result.pipe(
    validateWrappers(document, request.links),
    Result.andThen((wrappers) => preserveBindings(document, request, wrappers)),
  );
}
