import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
  TypedNoteEntry,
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
} from "./note-deletion-contract";

type PendingSource = Pick<Snapshot, "markdownLf" | "lineEndings"> & { draft: NoteDraft };

type ApprovedSource = { snapshot: Snapshot; draft?: NoteDraft };

type Approval = {
  preview: DeletionPreview;
  sources: readonly ApprovedSource[];
  campaign: Campaign;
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

function approveSources(
  snapshots: readonly Snapshot[],
  pendingSource: DeletionHost["pendingSource"],
) {
  return snapshots.map((snapshot): ApprovedSource => {
    const pending = pendingSource(snapshot.path);

    return pending
      ? {
          snapshot: {
            ...snapshot,
            markdownLf: pending.markdownLf,
            lineEndings: pending.lineEndings,
          },
          draft: pending.draft,
        }
      : { snapshot };
  });
}

async function prepareDeletion(
  host: DeletionHost,
  campaign: Campaign,
  target: NotePath,
): Result.ResultAsync<Approval, DeleteRestoreError> {
  const read = await readDeletionSources(host.workspace(), campaign, target);

  if (Result.isFailure(read)) return read;

  const sources = approveSources(read.value, (path) => host.pendingSource(path));

  const plan = planNoteDeletion(
    campaign,
    target,
    sources.map(({ snapshot }) => snapshot),
  );

  return Result.isSuccess(plan) ? Result.succeed({ preview: plan.value, sources, campaign }) : plan;
}

function matchesApproval(saved: Snapshot | undefined, { draft, snapshot }: ApprovedSource) {
  return (
    saved?.revision === (draft?.savedRevision ?? snapshot.revision) &&
    saved.markdownLf === snapshot.markdownLf &&
    saved.lineEndings.length === snapshot.lineEndings.length &&
    saved.lineEndings.every((ending, index) => ending === snapshot.lineEndings[index])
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
  const campaign = host.campaign();
  const { target, rewrites } = approval.preview;

  if (
    campaign?.workspace !== approval.campaign.workspace ||
    campaign.notes.length !== approval.sources.length
  ) {
    return Result.fail(stalePreview([target]));
  }

  const read = await readDeletionSources(host.workspace(), campaign, target);

  if (Result.isFailure(read)) return read;

  const byPath = new Map(read.value.map((snapshot) => [snapshot.path, snapshot]));

  const changed = approval.sources.flatMap((source) =>
    matchesApproval(byPath.get(source.snapshot.path), source) ? [] : [source.snapshot.path],
  );

  if (changed.length) return Result.fail(stalePreview(changed));

  return Result.succeed({
    workspace: campaign.workspace,
    operationId: newDeleteOperationId(),
    target,
    observed: read.value.map(({ path, revision }) => ({ path, revision })),
    rewrites: rewrites.map(({ base, changes }) => ({
      base: { path: base.path, revision: byPath.get(base.path)!.revision },
      changes,
    })),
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
