import { Result } from "@praha/byethrow";
import { formatImageDestination } from "../images/image-destination";
import {
  relativeNoteDestination,
  resolveNoteLink,
} from "../../authoring/note-links/note-destination";
import {
  readPfmDestinations,
  type PfmDestination,
} from "../../authoring/pfm/pfm-note-destinations";
import type { PfmReferenceContext } from "../../authoring/pfm/pfm-tree";
import { applySourceEditStep } from "../../drafts/source-edits";
import {
  noteTitleFromPath,
  type EditStep,
  type NoteMove,
  type NotePath,
  type RangeEdit,
  type ReferenceRewrite,
  type Snapshot,
  type TypedNoteEntry,
  type WorkspaceError,
} from "../../workspace/campaign-workspace";
import { notePropertiesFromSnapshot } from "../notes/note-properties";
import { preservesNoteMetadata } from "../note-parents/note-parent-metadata";
import { buildNoteHierarchy, type NoteHierarchy } from "../note-parents/note-hierarchy";
import { retargetNoteParent } from "./rename-note-parent";

type ReferenceContext = { catalog: PfmReferenceContext["campaign"]; entry: TypedNoteEntry };

type RewriteContext = {
  move: NoteMove;
  before: ReferenceContext;
  after: ReferenceContext;
  hierarchy: NoteHierarchy;
};

type SourceReferences = {
  references: readonly PfmDestination[];
  parent: RangeEdit | undefined;
};

function noteEntry(source: Snapshot) {
  return {
    path: source.path,
    title: noteTitleFromPath(source.path),
    properties: notePropertiesFromSnapshot(source),
  };
}

function readReferences(markdownLf: string, context: ReferenceContext) {
  return readPfmDestinations(markdownLf, {
    campaign: context.catalog,
    path: context.entry.path,
  });
}

function movedPath(move: NoteMove, path: NotePath) {
  return path === move.from ? move.to : path;
}

function needsRewrite(reference: PfmDestination, move: NoteMove) {
  return (
    reachesMovedNote(reference, move) &&
    reference.form !== "reference" &&
    reference.form !== "image-reference" &&
    !reference.destination.startsWith("#")
  );
}

function reachesMovedNote(reference: PfmDestination, move: NoteMove) {
  const { target } = reference;

  return (
    (target.kind === "campaign-note" && target.path === move.from) ||
    (target.kind === "note-image" && target.image.note === move.from)
  );
}

function pfmEdits(references: readonly PfmDestination[], context: RewriteContext) {
  const changes: RangeEdit[] = [];
  const noteDestination = relativeNoteDestination(context.after.entry.path, context.move.to);

  for (const reference of references) {
    if (!needsRewrite(reference, context.move)) continue;

    const span = reference.destinationPath;

    if (!span) return;

    const insertLf =
      reference.target.kind === "note-image"
        ? formatImageDestination({ note: context.move.to, file: reference.target.image.file })
        : noteDestination;

    changes.push({ ...span, insertLf, lineEndings: [] });
  }

  return changes;
}

function preservesTarget(
  before: Exclude<PfmDestination["target"], { kind: "inert" }>,
  after: PfmDestination["target"],
  move: NoteMove,
) {
  if (before.kind === "note-image") {
    return (
      after.kind === "note-image" &&
      after.image.note === movedPath(move, before.image.note) &&
      after.image.file === before.image.file
    );
  }

  return (
    after.kind === "campaign-note" &&
    after.path === movedPath(move, before.path) &&
    after.fragment === before.fragment
  );
}

function preservesReference(before: PfmDestination, after: PfmDestination, move: NoteMove) {
  if (before.form !== after.form || before.anchor !== after.anchor) return false;

  return before.target.kind === "inert"
    ? before.destination === after.destination
    : preservesTarget(before.target, after.target, move);
}

function verifiesReferences(
  original: readonly PfmDestination[],
  markdownLf: string,
  context: RewriteContext,
) {
  const read = readReferences(markdownLf, context.after);

  return (
    Result.isSuccess(read) &&
    read.value.length === original.length &&
    original.every((reference, index) =>
      preservesReference(reference, read.value[index], context.move),
    )
  );
}

function verifiesParent(before: string, after: string, context: RewriteContext) {
  const { entry, catalog: campaign } = context.after;
  const { parent: destination } = notePropertiesFromSnapshot({ markdownLf: after });
  const parent = destination && resolveNoteLink({ campaign, path: entry.path }, destination);

  return (
    parent &&
    parent.kind === "campaign-note" &&
    parent.path === context.move.to &&
    preservesNoteMetadata(before, after)
  );
}

function rewriteNoteParent(markdownLf: string, context: RewriteContext) {
  const parent = context.hierarchy.referenceFor(context.before.entry.path);

  if (parent.kind !== "location" || parent.path !== context.move.from) {
    return Result.succeed(undefined);
  }

  const destination = relativeNoteDestination(context.after.entry.path, context.move.to);
  const edit = retargetNoteParent(markdownLf, parent.destination, destination);

  return edit ? Result.succeed(edit) : Result.fail(unsafeRewrite(context.before.entry.path));
}

function unsafeRewrite(path: NotePath): WorkspaceError {
  return {
    kind: "conflict",
    path,
    message: `Prep Vibe couldn’t safely update references in “${path}”.`,
  };
}

function planStep(
  context: RewriteContext,
  { references, parent }: SourceReferences,
): Result.Result<EditStep | undefined, WorkspaceError> {
  const changes = pfmEdits(references, context);

  if (!changes) return Result.fail(unsafeRewrite(context.before.entry.path));

  if (parent) changes.unshift(parent);
  changes.sort((a, b) => a.fromUtf16 - b.fromUtf16);

  return Result.succeed(changes.length ? { changes } : undefined);
}

function verifyStep(
  source: Snapshot,
  context: RewriteContext,
  { references, parent }: SourceReferences,
  step: EditStep | undefined,
): Result.Result<EditStep | undefined, WorkspaceError> {
  const rewritten = step ? applySourceEditStep(source, step) : source;

  if (!rewritten) return Result.fail(unsafeRewrite(source.path));

  const { markdownLf } = rewritten;

  if (!verifiesReferences(references, markdownLf, context))
    return Result.fail(unsafeRewrite(source.path));

  if (parent && !verifiesParent(source.markdownLf, markdownLf, context))
    return Result.fail(unsafeRewrite(source.path));

  return Result.succeed(step);
}

function verifiedStep(source: Snapshot, context: RewriteContext, plan: SourceReferences) {
  if (
    !plan.parent &&
    !plan.references.some((reference) => reachesMovedNote(reference, context.move))
  ) {
    return Result.succeed(undefined);
  }

  return Result.pipe(
    planStep(context, plan),
    Result.andThen((step) => verifyStep(source, context, plan, step)),
  );
}

function rewriteSource(source: Snapshot, context: RewriteContext) {
  const { markdownLf, path: sourcePath, revision: base } = source;

  return Result.pipe(
    Result.sequence({
      references: Result.pipe(
        readReferences(markdownLf, context.before),
        Result.mapError(() => unsafeRewrite(sourcePath)),
      ),
      parent: rewriteNoteParent(markdownLf, context),
    }),
    Result.andThen((plan) => verifiedStep(source, context, plan)),
    Result.map((edit): ReferenceRewrite[] => (edit ? [{ source: sourcePath, base, edit }] : [])),
  );
}

export function planReferenceRewrites(
  move: NoteMove,
  sources: readonly Snapshot[],
): Result.Result<readonly ReferenceRewrite[], WorkspaceError> {
  const notes = sources.map(noteEntry);

  const renamed = notes.map((entry) =>
    entry.path === move.from
      ? { ...entry, path: move.to, title: noteTitleFromPath(move.to) }
      : entry,
  );

  const originalCatalog = { notes };
  const renamedCatalog = { notes: renamed };
  const hierarchy = buildNoteHierarchy(notes);

  return Result.pipe(
    Result.collect(
      sources.map((source, index) =>
        rewriteSource(source, {
          move,
          before: { catalog: originalCatalog, entry: notes[index] },
          after: { catalog: renamedCatalog, entry: renamed[index] },
          hierarchy,
        }),
      ),
    ),
    Result.mapError((failures) => failures[0] ?? unsafeRewrite(move.from)),
    Result.map((rewrites) => rewrites.flat()),
  );
}
