import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, Snapshot } from "./campaign-workspace";
import { planInlineBacklinks } from "./inline-backlinks";
import type {
  DeletionPreview,
  DeleteRestoreError,
  ReferenceOccurrence,
  NoteRewrite,
} from "./note-deletion-contract";
import { readFrontmatter } from "./note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "./note-properties";
import { resolveRoomParent } from "./room-parent";

function roomParentExcerpt(markdownLf: string, fallback: string) {
  const metadata = readFrontmatter(markdownLf);

  if (metadata?.format !== "yaml") return fallback;

  const yaml = readYamlProperties(metadata.header);

  if (!yaml) return fallback;

  const parent = yaml.get("parent", true);
  const pair = yaml.items.find(({ value }) => value === parent);

  return pair?.value
    ? metadata.header.slice(pair.key.range[0], pair.value.range[1]).trim()
    : fallback;
}

function roomReference(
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

function catalogWithCurrentProperties(
  campaign: Campaign,
  sources: ReadonlyMap<NotePath, Snapshot>,
) {
  const notes = campaign.notes.map((note) => {
    const source = sources.get(note.path);

    return source ? { ...note, properties: notePropertiesFromSnapshot(source) } : note;
  });

  return { ...campaign, notes };
}

function catalogAtPreview(
  campaign: Campaign,
  target: NotePath,
  sources: readonly Snapshot[],
): Result.Result<Campaign, DeleteRestoreError> {
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const expected = new Set(campaign.notes.map(({ path }) => path));

  if (byPath.size !== sources.length) return Result.fail(stalePreview([target]));

  const missing = [...expected].filter((path) => !byPath.has(path));

  if (missing.length) return Result.fail(unreadableNotes(missing));

  if (byPath.size !== expected.size || !expected.has(target)) {
    return Result.fail(stalePreview([target]));
  }

  return Result.succeed(catalogWithCurrentProperties(campaign, byPath));
}

function sourceDeletion(campaign: Campaign, target: NotePath, source: Snapshot) {
  const plan = planInlineBacklinks(campaign, target, source);

  if (Result.isFailure(plan)) return plan;

  const { occurrences, changes } = plan.value;
  const room = roomReference(source, campaign, target);
  const allOccurrences = room ? [room, ...occurrences] : occurrences;

  return Result.succeed({
    occurrences: allOccurrences,
    blocked: allOccurrences.length !== changes.length,
    rewrite: changes.length
      ? { base: { path: source.path, revision: source.revision }, changes }
      : undefined,
  });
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
  const rewrites: NoteRewrite[] = [];
  const blockedSources: NotePath[] = [];

  for (const source of sources) {
    if (source.path === target) continue;

    const plan = sourceDeletion(catalog.value, target, source);

    if (Result.isFailure(plan)) {
      unreadable.push(source.path);
      continue;
    }

    occurrences.push(...plan.value.occurrences);

    if (plan.value.blocked) blockedSources.push(source.path);

    if (plan.value.rewrite) rewrites.push(plan.value.rewrite);
  }

  if (unreadable.length) return Result.fail(unreadableNotes(unreadable));

  return Result.succeed({
    target,
    occurrences,
    observed: sources.map(({ path, revision }) => ({ path, revision })),
    rewrites,
    blockedSources,
  });
}
