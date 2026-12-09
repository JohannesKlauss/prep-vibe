import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, Snapshot } from "../../workspace/campaign-workspace";
import type {
  DeletionPreview,
  DeleteRestoreError,
  ReferenceOccurrence,
} from "./note-deletion-contract";
import { readFrontmatter } from "../notes/note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "../notes/note-properties";
import { resolveRoomParent } from "../room-parents/room-parent";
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
  source: Snapshot,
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

function noteReferences(source: Snapshot, campaign: Campaign, target: NotePath) {
  return Result.pipe(
    planReferenceLinks(campaign, target, source),
    Result.map(({ occurrences, changes }) => {
      const parent = roomParentReference(source, campaign, target);

      return {
        occurrences: parent ? [parent, ...occurrences] : occurrences,
        rewrite: changes.length ? { path: source.path, changes } : undefined,
      };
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
        "Prep Vibe couldn’t safely remove a Markdown reference. Remove it manually and try Delete again.",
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
      "Prep Vibe couldn’t check or safely remove Markdown references from these notes. Check their Markdown and try Delete again.",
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

function incomingReferences(catalog: Campaign, target: NotePath, sources: readonly Snapshot[]) {
  const others = sources.filter(({ path }) => path !== target);

  return Result.pipe(
    Result.collect(others, (source) => noteReferences(source, catalog, target)),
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
    Result.andThen((catalog) => incomingReferences(catalog, target, sources)),
    Result.map((references) => ({
      target,
      occurrences: references.flatMap(({ occurrences }) => occurrences),
      rewrites: references.flatMap(({ rewrite }) => rewrite ?? []),
    })),
  );
}
