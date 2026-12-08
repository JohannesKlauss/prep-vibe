import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
  TypedNoteEntry,
  WorkspaceHandle,
} from "./campaign-workspace";
import type { DraftTarget, NoteDraft } from "./draft";
import {
  readMutationSources,
  refreshMutationSources,
  settleMutationDrafts,
} from "./note-mutation-sources";
import { planNoteDeletion, stalePreview, unreadableNotes } from "./note-deletion";
import {
  newDeleteOperationId,
  type DeleteRestoreError,
  type DeleteNoteRequest,
  type DeleteReceipt,
  type DeletionPreview,
  type NoteVersion,
} from "./note-deletion-contract";

type PendingSource = Pick<Snapshot, "markdownLf" | "lineEndings"> & { draft: NoteDraft };

type Approval = {
  preview: DeletionPreview;
  workspace: WorkspaceHandle;
  overlays: ReadonlyMap<NotePath, PendingSource>;
};

type Confirmation =
  | { kind: "checking" | "deleting"; note: TypedNoteEntry }
  | {
      kind: "preview";
      note: TypedNoteEntry;
      approval: Approval;
    }
  | { kind: "error"; note: TypedNoteEntry; error: DeleteRestoreError; retryable: boolean };

type PendingDeletion = { request: DeleteNoteRequest; error: DeleteRestoreError };

type DeletionHost = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  canStart(): boolean;
  onStart(): void;
  pendingSource(path: NotePath): PendingSource | undefined;
  draftsToSettle(): Iterable<DraftTarget>;
  canSettle: (path: NotePath) => boolean;
  onSource(snapshot: Snapshot): void;
  onDelete(receipt: DeleteReceipt, note: TypedNoteEntry, sources: readonly Snapshot[]): void;
  onDismiss(): void;
};

function catalogDifference(campaign: Campaign, paths: readonly NotePath[]) {
  const expected = new Set(campaign.notes.map(({ path }) => path));
  const actual = new Set(paths);

  return [
    ...[...actual].filter((path) => !expected.has(path)),
    ...[...expected].filter((path) => !actual.has(path)),
  ];
}

async function readDeletionSources(
  workspace: CampaignWorkspace,
  campaign: Campaign,
  target: NotePath,
): Result.ResultAsync<readonly Snapshot[], DeleteRestoreError> {
  const paths = await workspace.deletionCatalog(campaign.workspace, target);

  if (Result.isFailure(paths)) return paths;

  const changed = catalogDifference(campaign, paths.value);

  if (changed.length) return Result.fail(stalePreview(changed));

  const { snapshots, missing } = await readMutationSources(
    workspace,
    campaign.workspace,
    campaign.notes.map(({ path }) => path),
  );

  return missing.length ? Result.fail(unreadableNotes(missing)) : Result.succeed(snapshots);
}

async function prepareDeletion(
  host: DeletionHost,
  campaign: Campaign,
  target: NotePath,
): Result.ResultAsync<Approval, DeleteRestoreError> {
  const read = await readDeletionSources(host.workspace(), campaign, target);

  if (Result.isFailure(read)) return read;

  const overlays = new Map<NotePath, PendingSource>();

  const sources = read.value.map((snapshot) => {
    const pending = host.pendingSource(snapshot.path);

    if (!pending) return snapshot;

    overlays.set(snapshot.path, pending);

    return { ...snapshot, markdownLf: pending.markdownLf, lineEndings: pending.lineEndings };
  });

  const plan = planNoteDeletion(campaign, target, sources);

  return Result.isSuccess(plan)
    ? Result.succeed({ preview: plan.value, workspace: campaign.workspace, overlays })
    : plan;
}

function matchesApproval(saved: Snapshot, pending: PendingSource) {
  return (
    saved.revision === pending.draft.savedRevision &&
    saved.markdownLf === pending.markdownLf &&
    saved.lineEndings.length === pending.lineEndings.length &&
    saved.lineEndings.every((ending, index) => ending === pending.lineEndings[index])
  );
}

async function settleDeletionDrafts(host: DeletionHost) {
  const blocked = await settleMutationDrafts([...host.draftsToSettle()], host.canSettle);

  if (blocked) {
    return Result.fail<DeleteRestoreError>({
      kind: "write-failed",
      message: `Prep Vibe couldn’t finish saving “${blocked.path}”. Review its draft and try again.`,
    });
  }

  return Result.succeed(undefined);
}

async function deletionRequest(
  host: DeletionHost,
  approval: Approval,
): Result.ResultAsync<DeleteNoteRequest, DeleteRestoreError> {
  const { workspace, preview, overlays } = approval;

  if (host.campaign()?.workspace !== workspace) return Result.fail(stalePreview([preview.target]));

  const { snapshots, missing } = await readMutationSources(host.workspace(), workspace, [
    ...overlays.keys(),
  ]);

  if (missing.length) return Result.fail(unreadableNotes(missing));

  const changed = snapshots.flatMap((source) =>
    matchesApproval(source, overlays.get(source.path)!) ? [] : [source.path],
  );

  if (changed.length) return Result.fail(stalePreview(changed));

  const revisions = new Map(snapshots.map(({ path, revision }) => [path, revision]));

  const savedVersion = (base: NoteVersion) => ({
    path: base.path,
    revision: revisions.get(base.path) ?? base.revision,
  });

  return Result.succeed({
    workspace,
    operationId: newDeleteOperationId(),
    target: preview.target,
    observed: preview.observed.map(savedVersion),
    rewrites: preview.rewrites.map(({ base, changes }) => ({ base: savedVersion(base), changes })),
  });
}

export function writingDeletion(host: DeletionHost) {
  let confirmation = $state.raw<Confirmation>();
  let row: HTMLButtonElement | undefined;
  const pending = new Map<NotePath, PendingDeletion>();

  function reportError(note: TypedNoteEntry, error: DeleteRestoreError) {
    confirmation = { note, kind: "error", error, retryable: pending.has(note.path) };
  }

  async function requestDelete(path: NotePath, origin: HTMLButtonElement) {
    if (confirmation || !host.canStart()) return;

    const campaign = host.campaign();
    const note = campaign?.notes.find((note) => note.path === path);

    if (!campaign || !note) return;

    host.onStart();
    row = origin;
    const unconfirmed = pending.get(path);

    if (unconfirmed) {
      reportError(note, unconfirmed.error);

      return;
    }

    await showPreview(campaign, note);
  }

  async function showPreview(campaign: Campaign, note: TypedNoteEntry) {
    const dialog = { note, kind: "checking" } satisfies Confirmation;
    confirmation = dialog;
    const planned = await prepareDeletion(host, campaign, note.path);

    if (confirmation !== dialog) return;

    if (Result.isFailure(planned)) {
      reportError(note, planned.error);

      return;
    }

    confirmation = { note, kind: "preview", approval: planned.value };
  }

  function confirm() {
    const dialog = confirmation;

    if (dialog?.kind === "preview" && !dialog.approval.preview.blockedSources.length) {
      return commit(dialog.note, dialog.approval);
    }
  }

  function checkUnconfirmedDeletion() {
    const dialog = confirmation;

    if (dialog?.kind !== "error") return;

    const outstanding = pending.get(dialog.note.path);

    if (outstanding) return commit(dialog.note, outstanding.request);
  }

  async function commit(note: TypedNoteEntry, approved: Approval | DeleteNoteRequest) {
    confirmation = { note, kind: "deleting" };
    const settled = await settleDeletionDrafts(host);

    if (Result.isFailure(settled)) {
      reportError(note, settled.error);

      return;
    }

    const request =
      "preview" in approved ? await deletionRequest(host, approved) : Result.succeed(approved);

    if (Result.isSuccess(request)) await sendDeletion(note, request.value);
    else reportError(note, request.error);
  }

  async function sendDeletion(note: TypedNoteEntry, request: DeleteNoteRequest) {
    const workspace = host.workspace();
    const result = await workspace.deleteNote(request);
    const paths = request.rewrites.map(({ base }) => base.path);

    if (Result.isFailure(result)) {
      if (result.error.kind === "recovery-incomplete") {
        pending.set(note.path, { request, error: result.error });
        await refreshMutationSources(workspace, request.workspace, paths, (source) =>
          host.onSource(source),
        );
      } else if (result.error.kind !== "recovery-needed") {
        pending.delete(note.path);
      }

      reportError(note, result.error);

      return;
    }

    const sources = pending.has(note.path)
      ? await readMutationSources(workspace, request.workspace, paths)
      : { snapshots: result.value.rewrites.map(({ snapshot }) => snapshot), missing: [] };

    if (sources.missing.length) {
      const error: DeleteRestoreError = {
        kind: "recovery-incomplete",
        paths: sources.missing,
        message: "Prep Vibe couldn’t read the latest versions of these notes. Try again.",
      };

      pending.set(note.path, { request, error });
      reportError(note, error);

      return;
    }

    pending.delete(note.path);
    row = undefined;
    confirmation = undefined;
    host.onDelete(result.value, note, sources.snapshots);
  }

  function dismiss() {
    if (!confirmation || confirmation.kind === "deleting") return;

    confirmation = undefined;
    host.onDismiss();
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
    reset: () => pending.clear(),
    requestDelete,
    checkUnconfirmedDeletion,
    confirm,
    dismiss,
    restoreRowFocus,
  };
}
