import { Result } from "@praha/byethrow";
import type { RangeEdit } from "../../workspace/campaign-workspace";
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

function compareEdit(
  source: string,
  context: NoteContext,
  edits: readonly RangeEdit[],
  expected: string,
) {
  const changed = replaceRanges(
    source,
    edits.map((span) => ({ span, replace: () => span.insertLf })),
  );

  if (changed === undefined) return false;

  const after = readPfmContent(changed, context);

  return Result.isSuccess(after) && meaningOf(changed, after.value) === expected;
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
};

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
  const { source, content, context } = document;
  const candidates = definitionCandidates(document, definitions);

  if (!wrappers.length && !candidates.length) {
    return Result.succeed({ edits: [], removedDefinitions: [] });
  }

  function editsFor(entries: readonly PfmDefinition[]) {
    return orderedEdits([...wrappers, ...entries.map(({ range }) => deleteRange(range))]);
  }

  const expected = meaningOf(source, content, links);

  const preservesMeaning = (entries: readonly PfmDefinition[]) =>
    compareEdit(source, context, editsFor(entries), expected);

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
