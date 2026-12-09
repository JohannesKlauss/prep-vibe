import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Campaign, NotePath, Snapshot } from "../../workspace/campaign-workspace";
import { mayDecodeDifferently, reopenedText, stageSourceChanges } from "../../drafts/source-edits";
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
} from "../notes/note-properties";
import { planRoomParentChange, resolveRoomParent } from "../room-parents/room-parent";
import { planReferenceLinks, type SourceReferenceError } from "./reference-link-plan";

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

function noteReferences(
  source: Snapshot,
  campaign: Campaign,
  target: NotePath,
  reopened?: ReopenedCatalog,
) {
  const parent = roomParentInEitherView(source, campaign, target, reopened);
  const propertyEdits = parent && planRoomParentRemoval(source, campaign);

  if (parent && !propertyEdits)
    return Result.fail<SourceReferenceError>({ kind: "unsafe-reference", path: source.path });

  return Result.pipe(
    planReferenceLinks(campaign, target, source, propertyEdits),
    Result.map(({ occurrences, changes }) => ({
      occurrences: parent ? [parent, ...occurrences] : occurrences,
      rewrite: changes.length ? { path: source.path, changes } : undefined,
    })),
  );
}

function planRoomParentRemoval(source: Snapshot, campaign: Campaign) {
  const plan = planRoomParentChange(source.markdownLf, campaign, {
    room: source.path,
    parent: Option.none(),
  });

  if (Result.isFailure(plan)) return;

  const staged = stageSourceChanges(source, plan.value.changes);
  const markdownLf = reopenedText(staged);

  if (markdownLf === undefined) return;

  if (sameNoteProperties(notePropertiesFromSnapshot({ markdownLf }), plan.value.properties))
    return staged.step?.changes;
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
    Result.collect(others, (source) => noteReferences(source, catalog, target, reopened)),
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
