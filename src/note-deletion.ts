import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, Snapshot } from "./campaign-workspace";
import type {
  DeletionPreview,
  DeleteRestoreError,
  ReferenceOccurrence,
} from "./note-deletion-contract";
import { readFrontmatter } from "./note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "./note-properties";
import { sourceReferences } from "./pfm-references";
import { resolveRoomParent } from "./room-parent";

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

function noteReferences(
  source: Snapshot,
  campaign: Campaign,
  target: NotePath,
): ReferenceOccurrence[] {
  const { path, markdownLf } = source;

  const occurrences = sourceReferences(markdownLf, { campaign, path }, target).map(
    ({ kind, span }) => ({
      source: path,
      kind,
      excerpt: markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
    }),
  );

  const room = campaign.notes.find((note) => note.path === path);
  const parent = room && resolveRoomParent(room, campaign);

  if (room && parent?.kind === "location" && parent.path === target) {
    occurrences.unshift({
      source: path,
      kind: "room-parent",
      excerpt: roomParentExcerpt(markdownLf, `parent: ${room.properties.parent}`),
    });
  }

  return occurrences;
}

export function unreadableNotes(paths: readonly NotePath[]): DeleteRestoreError {
  return {
    kind: "unreadable-notes",
    paths,
    message: "Prep Vibe couldn’t check these notes for references.",
  };
}

export function planNoteDeletion(
  campaign: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
): Result.Result<DeletionPreview, DeleteRestoreError> {
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const missing = campaign.notes.flatMap(({ path }) => (byPath.has(path) ? [] : [path]));

  if (missing.length) return Result.fail(unreadableNotes(missing));

  if (
    !byPath.has(target) ||
    sources.length !== byPath.size ||
    byPath.size !== campaign.notes.length
  ) {
    return Result.fail({
      kind: "stale-preview",
      paths: [target],
      message: "The campaign’s notes changed. Open Delete again to check the latest notes.",
    });
  }

  const catalog = {
    ...campaign,
    notes: campaign.notes.map((note) => {
      const source = byPath.get(note.path);

      return source ? { ...note, properties: notePropertiesFromSnapshot(source) } : note;
    }),
  };

  const unreadable: NotePath[] = [];
  const occurrences: ReferenceOccurrence[] = [];

  for (const source of sources) {
    if (source.path === target) continue;

    try {
      for (const occurrence of noteReferences(source, catalog, target))
        occurrences.push(occurrence);
    } catch {
      unreadable.push(source.path);
    }
  }

  if (unreadable.length) return Result.fail(unreadableNotes(unreadable));

  return Result.succeed({
    target,
    occurrences,
    observed: sources.map(({ path, revision }) => ({ path, revision })),
    rewrites: [],
  });
}
