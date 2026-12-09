import { Result } from "@praha/byethrow";
import type { Campaign, NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
import type { CompletedDeletion, DeleteRestoreError } from "./note-deletion-contract";
import {
  commitNoteDeletion,
  prepareDeletion,
  type DeletionHost,
  type DeletionReview,
} from "./delete-note";

type Confirmation =
  | { kind: "checking" | "deleting"; note: TypedNoteEntry }
  | ({ kind: "preview"; note: TypedNoteEntry } & DeletionReview)
  | { kind: "error"; note: TypedNoteEntry; error: DeleteRestoreError };

type Host = DeletionHost & {
  campaign(): Campaign | undefined;
  canStart(): boolean;
  onStart(): void;
  onDelete(deletion: CompletedDeletion, note: TypedNoteEntry): void;
};

export function writingDeletion(host: Host) {
  let confirmation = $state.raw<Confirmation>();
  let row: HTMLButtonElement | undefined;

  function reportError(note: TypedNoteEntry, error: DeleteRestoreError) {
    confirmation = { note, kind: "error", error };
  }

  async function requestDelete(path: NotePath, origin: HTMLButtonElement) {
    if (confirmation || !host.canStart()) return;

    const campaign = host.campaign();
    const note = campaign?.notes.find((note) => note.path === path);

    if (!campaign || !note) return;

    host.onStart();
    row = origin;
    const dialog = { note, kind: "checking" } satisfies Confirmation;
    confirmation = dialog;
    const planned = await prepareDeletion(host, campaign, path);

    if (confirmation !== dialog) return;

    if (Result.isFailure(planned)) {
      reportError(note, planned.error);

      return;
    }

    confirmation = { note, kind: "preview", ...planned.value };
  }

  async function confirm() {
    const dialog = confirmation;

    if (dialog?.kind !== "preview" || !dialog.approval) return;

    confirmation = { note: dialog.note, kind: "deleting" };
    const result = await commitNoteDeletion(host, dialog.approval);

    if (Result.isFailure(result)) {
      reportError(dialog.note, result.error);

      return;
    }

    row = undefined;
    const failure = result.value.cleanupFailure;

    if (failure) {
      reportError(dialog.note, {
        kind: "cleanup-failed",
        message:
          failure.kind === "unconfirmed"
            ? `The note was moved to Trash. ${failure.message} Check the affected notes for remaining backlinks.`
            : `The note was moved to Trash. ${failure.message} Backlinks still need to be removed from these notes.`,
        paths: failure.paths,
      });
    } else confirmation = undefined;
    host.onDelete(result.value, dialog.note);
  }

  function dismiss() {
    if (!confirmation || confirmation.kind === "deleting") return;

    confirmation = undefined;
  }

  function restoreRowFocus() {
    if (confirmation) return;

    row?.focus({ preventScroll: true });
    row = undefined;
  }

  return {
    get confirmation() {
      return confirmation;
    },
    get active() {
      return !!confirmation;
    },
    requestDelete,
    confirm,
    dismiss,
    restoreRowFocus,
  };
}
