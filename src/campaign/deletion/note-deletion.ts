import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import type {
  DeletionPreview,
  DeleteRestoreError,
  NoteRewrite,
  ReferenceOccurrence,
} from "./note-deletion-contract";
import { readFrontmatter } from "../notes/note-document";
import { notePropertiesFromSnapshot, readYamlProperties } from "../notes/note-properties";
import { sourceReferences } from "../../authoring/pfm/pfm-references";
import { resolveRoomParent } from "../room-parents/room-parent";
import type { SourceRange } from "../../authoring/pfm/pfm-tree";
import { unlinkLabelEscapes } from "../../authoring/pfm/pfm-unlink-label";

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

function removeRange(fromUtf16: number, toUtf16: number): RangeEdit {
  return { fromUtf16, toUtf16, insertLf: "", lineEndings: [] };
}

function stripLink(source: string, span: SourceRange, label: SourceRange): RangeEdit[] {
  return [
    removeRange(span.fromUtf16, label.fromUtf16),
    removeRange(label.toUtf16, span.toUtf16),
    ...unlinkLabelEscapes(source, span, label).map((position) => ({
      fromUtf16: position,
      toUtf16: position,
      insertLf: "\\",
      lineEndings: [],
    })),
  ];
}

function disjointEdits(changes: RangeEdit[]) {
  changes.sort((left, right) => left.fromUtf16 - right.fromUtf16);

  return changes.every((change, index) => !index || changes[index - 1].toUtf16 <= change.fromUtf16);
}

function noteReferences(source: Snapshot, campaign: Campaign, target: NotePath) {
  const { path, markdownLf } = source;

  return Result.pipe(
    sourceReferences(markdownLf, { campaign, path }, target),
    Result.mapError(() => path),
    Result.map((references) => {
      const changes = references.flatMap(({ span, label }) =>
        label ? stripLink(markdownLf, span, label) : [],
      );

      const canRewrite = changes.length > 0 && disjointEdits(changes);

      const occurrences: ReferenceOccurrence[] = references.map(({ kind, span, label }) => ({
        source: path,
        kind: label && canRewrite ? "inline-link" : kind,
        excerpt: markdownLf.slice(span.fromUtf16, span.toUtf16).trim(),
      }));

      const parent = roomParentReference(source, campaign, target);

      if (parent) occurrences.unshift(parent);

      const rewrite = canRewrite
        ? { base: { path, revision: source.revision }, changes }
        : undefined;

      return { occurrences, rewrite };
    }),
  );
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

function incomingReferences(catalog: Campaign, target: NotePath, sources: readonly Snapshot[]) {
  const others = sources.filter(({ path }) => path !== target);

  return Result.pipe(
    Result.collect(others, (source) => noteReferences(source, catalog, target)),
    Result.mapError(unreadableNotes),
  );
}

function observedVersions(sources: readonly Snapshot[]) {
  return sources.map(({ path, revision }) => ({ path, revision }));
}

function bindRewrites(rewrites: readonly NoteRewrite[], current: readonly Snapshot[]) {
  const versions = new Map(current.map(({ path, revision }) => [path, revision]));

  return Result.pipe(
    Result.collect(rewrites, ({ base: { path }, changes }) => {
      const revision = versions.get(path);

      return revision ? Result.succeed({ base: { path, revision }, changes }) : Result.fail(path);
    }),
    Result.mapError(stalePreview),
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
      observed: observedVersions(sources),
      rewrites: references.flatMap(({ rewrite }) => rewrite ?? []),
    })),
  );
}

export function planDeletionCommit(
  preview: Pick<DeletionPreview, "target" | "rewrites">,
  approved: readonly Snapshot[],
  current: readonly Snapshot[],
) {
  const remaining = new Map(current.map((snapshot) => [snapshot.path, snapshot]));

  if (remaining.size !== current.length) return Result.fail(stalePreview([preview.target]));

  const changed: NotePath[] = [];

  for (const { path, revision, markdownLf } of approved) {
    const source = remaining.get(path);
    remaining.delete(path);

    if (source?.revision !== revision || source.markdownLf !== markdownLf) changed.push(path);
  }

  for (const path of remaining.keys()) changed.push(path);

  return changed.length
    ? Result.fail(stalePreview(changed))
    : Result.pipe(
        bindRewrites(preview.rewrites, current),
        Result.map((rewrites) => ({
          target: preview.target,
          observed: observedVersions(current),
          rewrites,
        })),
      );
}
