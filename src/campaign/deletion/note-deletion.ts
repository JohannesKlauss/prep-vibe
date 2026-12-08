import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, Snapshot } from "../../workspace/campaign-workspace";
import type {
  DeletionPreview,
  DeleteRestoreError,
  ReferenceOccurrence,
} from "./note-deletion-contract";
import { readFrontmatter } from "../notes/note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "../notes/note-properties";
import { sourceReferences } from "../../authoring/pfm/pfm-references";
import { resolveRoomParent } from "../room-parents/room-parent";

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

  if (!room) return occurrences;

  const parent = resolveRoomParent(room, campaign);

  if (parent.kind === "location" && parent.path === target) {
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

export function planNoteDeletion(
  campaign: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
): Result.Result<DeletionPreview, DeleteRestoreError> {
  const catalog = catalogAtPreview(campaign, target, sources);

  if (Result.isFailure(catalog)) return catalog;

  const unreadable: NotePath[] = [];
  const occurrences: ReferenceOccurrence[] = [];

  for (const source of sources) {
    if (source.path === target) continue;

    try {
      for (const occurrence of noteReferences(source, catalog.value, target))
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
