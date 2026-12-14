import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { relativeNoteDestination } from "../../authoring/note-links/note-destination";
import type {
  Campaign,
  MarkdownDestination,
  NotePath,
  Snapshot,
  TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { readFrontmatter } from "../notes/note-document";
import {
  notePropertiesFromSnapshot,
  parentTypeFor,
  readProperties,
  readYamlProperties,
  sameNoteProperties,
  withNoteProperties,
  type NoteProperties,
  type ParentNoteType,
  type YamlNoteProperties,
} from "../notes/note-properties";
import { buildNoteHierarchy, type NoteHierarchy, type ParentReference } from "./note-hierarchy";
import { preservesNoteMetadata } from "./note-parent-metadata";
import { parentPropertyEdits } from "./note-parent-source";

export type NoteParentChange = { child: NotePath; parent: Option.Option<NotePath> };

export type ParentHistoryBlock = "parent-cycle" | "parent-save-pending";

export function wouldRestoreParentCycle(
  campaign: Campaign | undefined,
  child: NotePath,
  properties: NoteProperties,
) {
  if (properties.parent === undefined) return false;

  const updated = withNoteProperties(campaign, child, properties);

  return updated ? buildNoteHierarchy(updated.notes).placementFor(child).kind === "cycle" : false;
}

type ParentRuleError =
  | { kind: "not-parentable" }
  | { kind: "wrong-parent-type" | "would-cycle"; parentType: ParentNoteType };

type ParentSourceError = { kind: "metadata-unavailable" | "stale-source" };

export type ParentError = ParentRuleError | ParentSourceError;

type ParentDecision = {
  child: TypedNoteEntry;
  property: { kind: "unchanged" } | { kind: "replace"; destination?: MarkdownDestination };
};

function sameParent(current: ParentReference, parent: NotePath | undefined) {
  if (current.kind === "resolved") return current.path === parent;

  return current.kind === "unassigned" && parent === undefined;
}

function validateParent(
  hierarchy: NoteHierarchy,
  child: NotePath,
  parentType: ParentNoteType,
  parent?: NotePath,
): Result.Result<NotePath | undefined, ParentRuleError> {
  if (parent === undefined) return Result.succeed(undefined);

  if (hierarchy.noteAt(parent)?.properties.type !== parentType)
    return Result.fail({ kind: "wrong-parent-type", parentType });

  return hierarchy.eligibleParents(child).some(({ path }) => path === parent)
    ? Result.succeed(parent)
    : Result.fail({ kind: "would-cycle", parentType });
}

export function decideNoteParentChange(
  hierarchy: NoteHierarchy,
  change: NoteParentChange,
): Result.Result<ParentDecision, ParentRuleError> {
  const child = hierarchy.noteAt(change.child);
  const parentType = parentTypeFor(child?.properties.type);

  if (!child || !parentType) return Result.fail({ kind: "not-parentable" });

  return Result.pipe(
    validateParent(hierarchy, child.path, parentType, Option.unwrap(undefined)(change.parent)),
    Result.map((parent): ParentDecision => ({
      child,
      property: sameParent(hierarchy.referenceFor(child.path), parent)
        ? { kind: "unchanged" }
        : { kind: "replace", destination: parent && relativeNoteDestination(child.path, parent) },
    })),
  );
}

type ParentSource = { start: number; header: string; yaml: YamlNoteProperties };

function readParentSource(
  markdownLf: string,
  expected: NoteProperties,
): Result.Result<ParentSource, ParentSourceError> {
  const metadata = readFrontmatter(markdownLf);

  if (metadata?.format !== "yaml") return Result.fail({ kind: "metadata-unavailable" });

  const yaml = readYamlProperties(metadata.header);

  if (!yaml) return Result.fail({ kind: "metadata-unavailable" });

  return sameNoteProperties(readProperties(yaml), expected)
    ? Result.succeed({ start: metadata.start, header: metadata.header, yaml })
    : Result.fail({ kind: "stale-source" });
}

type NoteParentEdit = {
  changes: readonly { from: number; to: number; insert: string }[];
  properties: NoteProperties;
};

function planParentProperty(
  markdownLf: string,
  source: ParentSource,
  expected: NoteProperties,
  destination?: MarkdownDestination,
): Result.Result<NoteParentEdit, ParentSourceError> {
  const edits = parentPropertyEdits(source, destination);

  if (!edits) return Result.fail({ kind: "metadata-unavailable" });

  const changes = edits.map(({ from, to = from, insert = "" }) => ({
    from: source.start + from,
    to: source.start + to,
    insert,
  }));

  const rewritten = changes.reduceRight(
    (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
    markdownLf,
  );

  const updated = notePropertiesFromSnapshot({ markdownLf: rewritten });

  return updated.type === expected.type &&
    updated.parent === destination &&
    preservesNoteMetadata(markdownLf, rewritten)
    ? Result.succeed({ changes, properties: updated })
    : Result.fail({ kind: "metadata-unavailable" });
}

type EditSource = Pick<Snapshot, "path" | "markdownLf">;

export function planParentEdit(
  { path, markdownLf }: EditSource,
  { child, property }: ParentDecision,
): Result.Result<NoteParentEdit, ParentSourceError> {
  if (path !== child.path) return Result.fail({ kind: "stale-source" });

  return Result.pipe(
    readParentSource(markdownLf, child.properties),
    Result.andThen((source) =>
      property.kind === "unchanged"
        ? Result.succeed({ changes: [], properties: child.properties })
        : planParentProperty(markdownLf, source, child.properties, property.destination),
    ),
  );
}

export function planNoteParentChange(
  source: EditSource,
  hierarchy: NoteHierarchy,
  change: NoteParentChange,
): Result.Result<NoteParentEdit, ParentError> {
  return Result.pipe(
    decideNoteParentChange(hierarchy, change),
    Result.andThen((decision) => planParentEdit(source, decision)),
  );
}
