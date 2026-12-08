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
  readMutationSnapshot,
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

type PendingSource = { draft: NoteDraft; markdownLf: string };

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
      occurrences: DeletionPreview["occurrences"];
      blocked: boolean;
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

  const sources: Snapshot[] = [];
  const unreadable: NotePath[] = [];
  const readLimit = 8;

  for (let index = 0; index < campaign.notes.length; index += readLimit) {
    const batch = await Promise.all(
      campaign.notes
        .slice(index, index + readLimit)
        .map(({ path }) => readMutationSnapshot(workspace, campaign.workspace, path)),
    );

    for (const { path, snapshot } of batch) {
      if (snapshot) sources.push(snapshot);
      else unreadable.push(path);
    }
  }

  return unreadable.length ? Result.fail(unreadableNotes(unreadable)) : Result.succeed(sources);
}

function approveSources(
  snapshots: readonly Snapshot[],
  pendingSource: DeletionHost["pendingSource"],
) {
  return snapshots.map((snapshot): ApprovedSource => {
    const pending = pendingSource(snapshot.path);

    return pending
      ? { snapshot: { ...snapshot, markdownLf: pending.markdownLf }, draft: pending.draft }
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

function changedSinceApproval(current: readonly Snapshot[], approved: readonly ApprovedSource[]) {
  const byPath = new Map(current.map((snapshot) => [snapshot.path, snapshot]));

  return approved.flatMap(({ snapshot, draft }) => {
    const saved = byPath.get(snapshot.path);
    const expectedRevision = draft?.savedRevision ?? snapshot.revision;

    return saved?.revision === expectedRevision && saved.markdownLf === snapshot.markdownLf
      ? []
      : [snapshot.path];
  });
}

async function deletionPlanAfterSaving(host: DeletionHost, approval: Approval) {
  const campaign = host.campaign();
  const { target } = approval.preview;

  if (
    campaign?.workspace !== approval.campaign.workspace ||
    campaign.notes.length !== approval.sources.length
  ) {
    return Result.fail(stalePreview([target]));
  }

  const workspace = host.workspace();
  const read = await readDeletionSources(workspace, campaign, target);

  if (Result.isFailure(read)) return read;

  const changed = changedSinceApproval(read.value, approval.sources);

  if (changed.length) return Result.fail(stalePreview(changed));

  return planNoteDeletion(campaign, target, read.value);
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
  const settled = await settleDeletionDrafts(host);

  if (Result.isFailure(settled)) return settled;

  const plan = await deletionPlanAfterSaving(host, approval);

  if (Result.isFailure(plan)) return plan;

  const { blockedSources, target, observed, rewrites } = plan.value;

  if (blockedSources.length) {
    return Result.fail<DeleteRestoreError>({
      kind: "delete-blocked",
      paths: blockedSources,
      message: "Remove the references in these notes before moving this note to Trash.",
    });
  }

  return Result.succeed({
    workspace: approval.campaign.workspace,
    operationId: newDeleteOperationId(),
    target,
    observed,
    rewrites,
  });
}

export function writingDeletion(host: DeletionHost) {
  let confirmation = $state.raw<Confirmation>();
  let approval: Approval | undefined;
  let row: HTMLButtonElement | undefined;
  const pending = new Map<NotePath, PendingDeletion>();

  function reportError(note: TypedNoteEntry, error: DeleteRestoreError) {
    approval = undefined;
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

    approval = planned.value;
    confirmation = {
      note,
      kind: "preview",
      occurrences: approval.preview.occurrences,
      blocked: approval.preview.blockedSources.length > 0,
    };
  }

  async function confirm() {
    const dialog = confirmation;

    if (dialog?.kind !== "preview" || dialog.blocked) return;

    if (!approval) return;

    const approved = approval;
    approval = undefined;
    confirmation = { note: dialog.note, kind: "deleting" };
    const request = await deletionRequest(host, approved);

    if (Result.isFailure(request)) {
      reportError(dialog.note, request.error);

      return;
    }

    await sendDeletion(dialog.note, request.value);
  }

  async function checkUnconfirmedDeletion() {
    const dialog = confirmation;

    if (dialog?.kind !== "error") return;

    const outstanding = pending.get(dialog.note.path);

    if (!outstanding) return;

    confirmation = { note: dialog.note, kind: "deleting" };
    const settled = await settleDeletionDrafts(host);

    if (Result.isFailure(settled)) {
      reportError(dialog.note, settled.error);

      return;
    }

    await sendDeletion(dialog.note, outstanding.request, true);
  }

  async function sendDeletion(note: TypedNoteEntry, request: DeleteNoteRequest, checking = false) {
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

    const sources = checking
      ? await readMutationSources(workspace, request.workspace, paths)
      : result.value.rewrites.map(({ snapshot }) => snapshot);

    pending.delete(note.path);
    row = undefined;
    confirmation = undefined;
    host.onDelete(result.value, note, sources);
  }

  function dismiss() {
    if (!confirmation || confirmation.kind === "deleting") return;

    approval = undefined;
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
