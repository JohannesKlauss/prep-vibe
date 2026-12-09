import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import {
  applySourceEditStep,
  mayDecodeDifferently,
  reopenedText,
  stageSourceChanges,
  type SourceText,
} from "../../drafts/source-edits";
import type {
  DeletionPreview,
  DeleteRestoreError,
  ReferenceOccurrence,
} from "./note-deletion-contract";
import { readFrontmatter } from "../notes/note-document";
import {
  notePropertiesFromSnapshot,
  readYamlProperties,
  sameNoteProperties,
  type NoteProperties,
} from "../notes/note-properties";
import { planRoomParentChange, resolveRoomParent } from "../room-parents/room-parent";
import { preservesRoomMetadata } from "../room-parents/room-parent-metadata";
import { planPfmReferenceCleanup, type SourceReferenceError } from "./reference-link-plan";

function roomParentExcerpt(markdownLf: string, fallback: string) {
  const metadata = readFrontmatter(markdownLf);

  if (metadata?.format !== "yaml") return fallback;

  const yaml = readYamlProperties(metadata.header);
  const parent = yaml?.get("parent", true);
  const pair = yaml?.items.find(({ value }) => value === parent);

  return pair?.value
    ? metadata.header.slice(pair.key.range[0], pair.value.range[1]).trim()
    : fallback;
}

function roomParentReference(
  source: Pick<Snapshot, "path" | "markdownLf">,
  campaign: Campaign,
  target: NotePath,
): ReferenceOccurrence | undefined {
  const room = campaign.notes.find((note) => note.path === source.path);

  if (!room) return;

  const parent = resolveRoomParent(room, campaign);

  if (parent.kind !== "location" || parent.path !== target) return;

  return {
    source: source.path,
    kind: "room-parent",
    excerpt: roomParentExcerpt(source.markdownLf, `parent: ${room.properties.parent}`),
  };
}

type ReopenedCatalog = { campaign: Campaign; markdown: ReadonlyMap<NotePath, string> };

function roomParentInEitherView(
  source: Snapshot,
  campaign: Campaign,
  target: NotePath,
  reopened?: ReopenedCatalog,
) {
  const staged = roomParentReference(source, campaign, target);

  if (staged || !reopened) return staged;

  const { path } = source;
  const markdownLf = reopened.markdown.get(path) ?? source.markdownLf;

  return roomParentReference({ path, markdownLf }, reopened.campaign, target);
}

type LinkedContentChanges = {
  occurrences: readonly ReferenceOccurrence[];
  changes: readonly RangeEdit[];
};

function unsafeReference(path: NotePath): SourceReferenceError {
  return { kind: "unsafe-reference", path };
}

function planRoomParentCleanup(
  source: Snapshot,
  campaign: Campaign,
  target: NotePath,
  reopened?: ReopenedCatalog,
) {
  const occurrence = roomParentInEitherView(source, campaign, target, reopened);

  if (!occurrence) return Result.succeed(undefined);

  const plan = planRoomParentChange(source.markdownLf, campaign, {
    room: source.path,
    parent: Option.none(),
  });

  if (Result.isFailure(plan)) return Result.fail(unsafeReference(source.path));

  const { step } = stageSourceChanges(source, plan.value.changes);

  return step
    ? Result.succeed({ occurrence, changes: step.changes, properties: plan.value.properties })
    : Result.fail(unsafeReference(source.path));
}

function verifiesRoomCleanup(
  source: SourceText,
  rewritten: SourceText,
  properties: NoteProperties,
) {
  const before = reopenedText(source);
  const markdownLf = reopenedText(rewritten);

  if (before === undefined || markdownLf === undefined) return false;

  if (!sameNoteProperties(notePropertiesFromSnapshot(rewritten), properties)) return false;

  return (
    sameNoteProperties(notePropertiesFromSnapshot({ markdownLf }), properties) &&
    preservesRoomMetadata(before, markdownLf)
  );
}

function planLinkedContent(
  source: Snapshot,
  campaign: Campaign,
  target: NotePath,
  reopened?: ReopenedCatalog,
): Result.Result<LinkedContentChanges, SourceReferenceError> {
  return Result.pipe(
    Result.sequence({
      pfm: planPfmReferenceCleanup(campaign, target, source),
      room: planRoomParentCleanup(source, campaign, target, reopened),
    }),
    Result.andThen(({ pfm, room }) => {
      if (!room) return Result.succeed({ occurrences: pfm.occurrences, changes: pfm.changes });

      const changes = [...room.changes, ...pfm.changes].sort((a, b) => a.fromUtf16 - b.fromUtf16);
      const rewritten = applySourceEditStep(source, { changes });

      if (!rewritten || !pfm.verifies(rewritten)) return Result.fail(unsafeReference(source.path));

      if (!verifiesRoomCleanup(source, rewritten, room.properties))
        return Result.fail(unsafeReference(source.path));

      return Result.succeed({ occurrences: [room.occurrence, ...pfm.occurrences], changes });
    }),
  );
}

export function unreadableNotes(
  paths: readonly NotePath[],
  cause?: AggregateError,
): DeleteRestoreError {
  return {
    kind: "unreadable-notes",
    paths,
    message: "Prep Vibe couldn’t check these notes for references.",
    cause,
  };
}

function reportSourceFailures(errors: readonly SourceReferenceError[]): DeleteRestoreError {
  const paths = errors.map(({ path }) => path);
  const unreadable = errors.filter(({ kind }) => kind === "unreadable-notes");

  if (!unreadable.length) {
    return {
      kind: "unsafe-reference",
      paths,
      message:
        "Prep Vibe couldn’t safely remove a reference. Remove it manually and try Delete again.",
    };
  }

  const cause = new AggregateError(
    errors,
    "Couldn’t plan reference cleanup for these source notes.",
  );

  if (unreadable.length === errors.length) return unreadableNotes(paths, cause);

  return {
    kind: "unreadable-notes",
    paths,
    message:
      "Prep Vibe couldn’t check or safely remove references from these notes. Review them and try Delete again.",
    cause,
  };
}

export function stalePreview(paths: readonly NotePath[]): DeleteRestoreError {
  return {
    kind: "stale-preview",
    paths,
    message: "The campaign’s notes changed. Open Delete again to check the latest notes.",
  };
}

function catalogAtPreview(
  campaign: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
): Result.Result<Campaign, DeleteRestoreError> {
  const remaining = new Map(sources.map((source) => [source.path, source]));

  if (remaining.size !== sources.length) return Result.fail(stalePreview([target]));

  const missing: NotePath[] = [];

  const notes = campaign.notes.map((note) => {
    const source = remaining.get(note.path);

    if (!source) {
      missing.push(note.path);

      return note;
    }

    remaining.delete(note.path);

    return { ...note, properties: notePropertiesFromSnapshot(source) };
  });

  if (missing.length) return Result.fail(unreadableNotes(missing));

  if (remaining.size || !notes.some(({ path }) => path === target))
    return Result.fail(stalePreview([target]));

  return Result.succeed({ ...campaign, notes });
}

function catalogAfterReopening(
  staged: Campaign,
  sources: readonly Snapshot[],
): Result.Result<ReopenedCatalog | undefined, DeleteRestoreError> {
  const markdown = new Map<NotePath, string>();
  const unverified: SourceReferenceError[] = [];

  for (const source of sources) {
    if (!mayDecodeDifferently(source)) continue;

    const reopened = reopenedText(source);

    if (reopened === undefined) unverified.push({ kind: "unsafe-reference", path: source.path });
    else if (reopened !== source.markdownLf) markdown.set(source.path, reopened);
  }

  if (unverified.length) return Result.fail(reportSourceFailures(unverified));

  if (!markdown.size) return Result.succeed(undefined);

  const notes = staged.notes.map((note) => {
    const markdownLf = markdown.get(note.path);

    return markdownLf === undefined
      ? note
      : { ...note, properties: notePropertiesFromSnapshot({ markdownLf }) };
  });

  return Result.succeed({ campaign: { ...staged, notes }, markdown });
}

function incomingReferences(
  catalog: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
  reopened?: ReopenedCatalog,
) {
  const others = sources.filter(({ path }) => path !== target);

  return Result.pipe(
    Result.collect(others, (source) =>
      Result.pipe(
        planLinkedContent(source, catalog, target, reopened),
        Result.map(({ occurrences, changes }) => ({
          occurrences,
          rewrite: changes.length ? { path: source.path, changes } : undefined,
        })),
      ),
    ),
    Result.mapError(reportSourceFailures),
  );
}

export function planNoteDeletion(
  campaign: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
): Result.Result<DeletionPreview, DeleteRestoreError> {
  return Result.pipe(
    catalogAtPreview(campaign, target, sources),
    Result.andThen((catalog) =>
      Result.pipe(
        catalogAfterReopening(catalog, sources),
        Result.andThen((reopened) => incomingReferences(catalog, target, sources, reopened)),
      ),
    ),
    Result.map((references) => ({
      target,
      occurrences: references.flatMap(({ occurrences }) => occurrences),
      rewrites: references.flatMap(({ rewrite }) => rewrite ?? []),
    })),
  );
}
