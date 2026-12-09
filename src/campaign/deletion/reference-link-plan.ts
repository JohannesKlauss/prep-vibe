import { Result } from "@praha/byethrow";
import {
  referenceContent,
  unlinkLabelEdits,
  type EditableBacklink,
} from "../../authoring/pfm/pfm-unlink-label";
import { sourceReferences } from "../../authoring/pfm/pfm-references";
import type { PfmSourceError } from "../../authoring/pfm/pfm-syntax";
import { intersects, replaceRanges, type NoteContext } from "../../authoring/pfm/pfm-tree";
import { protectPfm } from "../../authoring/pfm/pfm-protection";
import { detectNoteFormat } from "../../authoring/pfm/note-protection";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";

type ReferenceLinkChanges = {
  occurrences: readonly ReferenceOccurrence[];
  changes: readonly RangeEdit[];
};

type LocatedReference = Result.InferSuccess<ReturnType<typeof sourceReferences>>[number];

export type SourceReferenceError =
  | { kind: "unreadable-notes"; path: NotePath; cause: PfmSourceError }
  | { kind: "unsafe-reference"; path: NotePath };

function unsafeReference(path: NotePath): SourceReferenceError {
  return { kind: "unsafe-reference", path };
}

type UsagePlan = { edits: readonly RangeEdit[]; inlineVerified: boolean };

function planUsages(
  source: Snapshot,
  references: readonly LocatedReference[],
  context: NoteContext,
  target: NotePath,
): Result.Result<UsagePlan, SourceReferenceError> {
  const explicit = references.filter(({ kind }) => kind === "reference-link");

  if (explicit.some(({ label }) => !label)) return Result.fail(unsafeReference(source.path));

  const labels = (links: readonly LocatedReference[]) =>
    links.flatMap(({ span, label, kind }): EditableBacklink[] =>
      label ? [{ span, label, kind: kind === "reference-link" ? "reference" : "inline" }] : [],
    );

  const combined = unlinkLabelEdits(source, labels(references), context, target);

  if (combined) return Result.succeed({ edits: combined, inlineVerified: true });

  const referenceEdits = unlinkLabelEdits(source, labels(explicit), context, target);

  if (explicit.length && !referenceEdits) return Result.fail(unsafeReference(source.path));

  return Result.succeed({ edits: referenceEdits ?? [], inlineVerified: false });
}

function sortedEdits(edits: readonly RangeEdit[]) {
  return [...edits].sort((a, b) => a.fromUtf16 - b.fromUtf16);
}

function applyEdits(markdown: string, edits: readonly RangeEdit[]) {
  return replaceRanges(
    markdown,
    sortedEdits(edits).map((span) => ({ span, replace: () => span.insertLf })),
  );
}

function removeDefinition({ span }: LocatedReference): RangeEdit {
  return { ...span, insertLf: "", lineEndings: [] };
}

function removableDefinitions(
  candidates: readonly LocatedReference[],
  preservesBindings: (definitions: readonly LocatedReference[]) => boolean,
) {
  if (preservesBindings(candidates)) return candidates;

  const stale: LocatedReference[] = [];
  const remaining = new Set(candidates);
  let previousSize: number;

  do {
    previousSize = remaining.size;

    for (const definition of remaining) {
      stale.push(definition);

      if (preservesBindings(stale)) remaining.delete(definition);
      else stale.pop();
    }
  } while (remaining.size && remaining.size < previousSize);

  return stale;
}

function planDefinitions(
  source: Snapshot,
  definitions: readonly LocatedReference[],
  usageEdits: readonly RangeEdit[],
  context: NoteContext,
) {
  if (!definitions.length) return [];

  const { markdownLf } = source;
  const protectedRanges = protectPfm(markdownLf).ranges;

  const candidates = definitions.filter(({ span }) =>
    protectedRanges.every((hidden) => !intersects(hidden, span)),
  );

  if (!candidates.length) return [];

  const afterUsages = applyEdits(markdownLf, usageEdits);

  if (afterUsages === undefined) return [];

  // Remaining links and images may depend on the first effective definition.
  const baseline = referenceContent({ markdownLf: afterUsages }, context);

  if (baseline === undefined) return [];

  const format = detectNoteFormat(markdownLf);

  function preservesBindings(definitions: readonly LocatedReference[]) {
    const markdown = applyEdits(markdownLf, usageEdits.concat(definitions.map(removeDefinition)));

    return (
      markdown !== undefined &&
      detectNoteFormat(markdown) === format &&
      referenceContent({ markdownLf: markdown }, context) === baseline
    );
  }

  return removableDefinitions(candidates, preservesBindings);
}

function toOccurrence(source: Snapshot, reference: LocatedReference, inlineVerified: boolean) {
  const { span, kind, label } = reference;
  const inlineKind = inlineVerified ? "inline-link" : "format-sensitive-link";

  return {
    source: source.path,
    kind: kind === "link" && label ? inlineKind : kind,
    excerpt: source.markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
  };
}

function finishPlan(
  source: Snapshot,
  references: readonly LocatedReference[],
  { edits, inlineVerified }: UsagePlan,
  context: NoteContext,
): ReferenceLinkChanges {
  const definitions = references.filter(({ kind }) => kind === "reference-definition");
  const stale = new Set(planDefinitions(source, definitions, edits, context));

  const changes = sortedEdits([...edits, ...Array.from(stale, removeDefinition)]);

  const occurrences = references.flatMap((reference) =>
    reference.kind === "reference-definition" && !stale.has(reference)
      ? []
      : [toOccurrence(source, reference, inlineVerified)],
  );

  return { occurrences, changes };
}

export function planReferenceLinks(
  campaign: Campaign,
  target: NotePath,
  source: Snapshot,
): Result.Result<ReferenceLinkChanges, SourceReferenceError> {
  const context = { campaign, path: source.path };

  return Result.pipe(
    sourceReferences(source.markdownLf, context, target),
    Result.mapError((cause): SourceReferenceError =>
      "kind" in cause
        ? unsafeReference(source.path)
        : { kind: "unreadable-notes", path: source.path, cause },
    ),
    Result.andThen((references) =>
      Result.pipe(
        planUsages(source, references, context, target),
        Result.map((usages) => finishPlan(source, references, usages, context)),
      ),
    ),
  );
}
