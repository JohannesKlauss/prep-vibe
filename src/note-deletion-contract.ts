import * as v from "valibot";
import type {
  NotePath,
  RangeEdit,
  Revision,
  Snapshot,
  WorkspaceError,
  WorkspaceHandle,
} from "./campaign-workspace";

export const deleteOperationId = v.pipe(v.string(), v.uuid(), v.brand("DeleteOperationId"));
export const deletionId = v.pipe(v.string(), v.uuid(), v.brand("DeletionId"));

export type DeleteOperationId = v.InferOutput<typeof deleteOperationId>;

export type DeletionId = v.InferOutput<typeof deletionId>;

export function newDeleteOperationId() {
  return v.parse(deleteOperationId, crypto.randomUUID());
}

export type NoteVersion = { path: NotePath; revision: Revision };

export type NoteRewrite = { base: NoteVersion; changes: readonly RangeEdit[] };

export function matchesRewritePaths(expected: readonly NotePath[], actual: readonly NotePath[]) {
  const paths = new Set(actual);

  return (
    paths.size === actual.length &&
    paths.size === expected.length &&
    expected.every((path) => paths.delete(path))
  );
}

export type ReferenceOccurrence = {
  source: NotePath;
  excerpt: string;
  kind: "link" | "embed" | "room-parent" | "reference-definition";
};

export type DeletionPreview = {
  blockedSources: readonly NotePath[];
  target: NotePath;
  occurrences: readonly ReferenceOccurrence[];
  observed: readonly NoteVersion[];
  rewrites: readonly NoteRewrite[];
};

export type DeleteNoteRequest = {
  workspace: WorkspaceHandle;
  operationId: DeleteOperationId;
  target: NotePath;
  observed: readonly NoteVersion[];
  rewrites: readonly NoteRewrite[];
};

export type CommittedRewrite = { snapshot: Snapshot; inverse: readonly RangeEdit[] };

export type DeleteReceipt = {
  deletionId: DeletionId;
  target: NotePath;
  rewrites: readonly CommittedRewrite[];
};

export type RestoreNoteRequest = {
  workspace: WorkspaceHandle;
  operationId: DeleteOperationId;
  deletionId: DeletionId;
  rewrites: readonly NoteRewrite[];
};

export type RestoreReceipt = { target: Snapshot; sources: readonly Snapshot[] };

export type DeleteRestoreError =
  | WorkspaceError
  | {
      kind:
        | "unreadable-notes"
        | "stale-preview"
        | "restore-blocked"
        | "recovery-incomplete"
        | "rewrite-failed";
      paths: readonly NotePath[];
      message: string;
    }
  | { kind: "trash-unavailable"; path: NotePath; message: string };
