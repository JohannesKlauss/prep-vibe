import * as v from "valibot";
import type {
  NotePath,
  RangeEdit,
  Revision,
  Snapshot,
  WorkspaceError,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";

export const deleteOperationId = v.pipe(v.string(), v.uuid(), v.brand("DeleteOperationId"));
export const deletionId = v.pipe(v.string(), v.uuid(), v.brand("DeletionId"));

export type DeleteOperationId = v.InferOutput<typeof deleteOperationId>;

export type DeletionId = v.InferOutput<typeof deletionId>;

export function newDeleteOperationId() {
  return v.parse(deleteOperationId, crypto.randomUUID());
}

export type NoteVersion = { path: NotePath; revision: Revision };

export type ReferenceOccurrence = {
  source: NotePath;
  excerpt: string;
  kind: "inline-link" | "reference-link" | "embed" | "room-parent" | "reference-definition";
};

export type DeletionPreview = {
  target: NotePath;
  occurrences: readonly ReferenceOccurrence[];
  rewrites: readonly { path: NotePath; changes: readonly RangeEdit[] }[];
};

export type DeleteNoteRequest = {
  workspace: WorkspaceHandle;
  operationId: DeleteOperationId;
  target: NotePath;
  observed: readonly NoteVersion[];
  rewrites: readonly [];
};

export type CommittedRewrite = {
  snapshot: Snapshot;
  changes: readonly RangeEdit[];
  recoveryWarning?: string;
};

export type DeleteReceipt = {
  deletionId: DeletionId;
  target: NotePath;
  rewrites: readonly [];
};

type AffectedCleanup = { paths: readonly NotePath[]; message: string };

export type CleanupFailure =
  | (AffectedCleanup & { kind: "incomplete" | "interrupted" })
  | (AffectedCleanup & { kind: "unconfirmed"; attempted: NotePath });

export type CompletedDeletion = {
  receipt: DeleteReceipt;
  rewrites: readonly CommittedRewrite[];
  cleanupFailure?: CleanupFailure;
};

export type RestoreNoteRequest = {
  workspace: WorkspaceHandle;
  operationId: DeleteOperationId;
  deletionId: DeletionId;
  rewrites: readonly [];
};

export type RestoreReceipt = { target: Snapshot; sources: readonly Snapshot[] };

export type DeleteRestoreError =
  | WorkspaceError
  | {
      kind:
        | "unreadable-notes"
        | "unsafe-reference"
        | "stale-preview"
        | "restore-blocked"
        | "recovery-incomplete"
        | "cleanup-failed";
      paths: readonly NotePath[];
      message: string;
      cause?: AggregateError;
    }
  | { kind: "trash-unavailable"; path: NotePath; message: string };
