import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
  TypedNoteEntry,
} from "./campaign-workspace";
import type { NoteDraft } from "./draft";
import { planNoteDeletion, unreadableNotes } from "./note-deletion";
import {
  newDeleteOperationId,
  type DeleteRestoreError,
  type DeletionPreview,
} from "./note-deletion-contract";

type PendingSource = { draft: NoteDraft; markdownLf: string };

type ApprovedSource = { snapshot: Snapshot; draft?: NoteDraft };

type Approval = {
  preview: DeletionPreview;
  sources: readonly ApprovedSource[];
  campaign: Campaign;
};

type Confirmation = {
  note: TypedNoteEntry;
  origin: HTMLButtonElement;
} & (
  | { kind: "checking" | "deleting" }
  | { kind: "preview"; approval: Approval }
  | { kind: "error"; error: DeleteRestoreError }
);

type DeletionHost = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  canStart(): boolean;
  onStart(): void;
  pendingSource(path: NotePath): PendingSource | undefined;
  settleDrafts(): Promise<NotePath | undefined>;
  onDelete(path: NotePath): void;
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
      campaign.notes.slice(index, index + readLimit).map(async ({ path }) => {
        try {
          const read = await workspace.readNote(campaign.workspace, path);

          if (Result.isSuccess(read) && read.value.path === path)
            return { path, snapshot: read.value };
        } catch {
          // A failed adapter read still belongs to this catalog path.
        }

        return { path };
      }),
    );

    for (const { path, snapshot } of batch) {
      if (snapshot) sources.push(snapshot);
      else unreadable.push(path);
    }
  }

  return unreadable.length ? Result.fail(unreadableNotes(unreadable)) : Result.succeed(sources);
}

function stalePreview(paths: readonly NotePath[]): DeleteRestoreError {
  return {
    kind: "stale-preview",
    paths,
    message: "The campaign’s notes changed. Open Delete again to check the latest notes.",
  };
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

async function commitNoteDeletion(host: DeletionHost, approval: Approval) {
  const blocked = await host.settleDrafts();

  if (blocked) {
    return Result.fail<DeleteRestoreError>({
      kind: "write-failed",
      message: `Prep Vibe couldn’t finish saving “${blocked}”. Review its draft and try again.`,
    });
  }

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

  return workspace.deleteNote({
    workspace: campaign.workspace,
    operationId: newDeleteOperationId(),
    target,
    observed: read.value.map(({ path, revision }) => ({ path, revision })),
    rewrites: approval.preview.rewrites,
  });
}

export function writingDeletion(host: DeletionHost) {
  let confirmation = $state.raw<Confirmation>();
  let dismissedOrigin: HTMLButtonElement | undefined;

  function reportError(dialog: Confirmation, error: DeleteRestoreError) {
    confirmation = { note: dialog.note, origin: dialog.origin, kind: "error", error };
  }

  async function requestDelete(path: NotePath, origin: HTMLButtonElement) {
    const campaign = host.campaign();
    const note = campaign?.notes.find((note) => note.path === path);

    if (!campaign || !note || confirmation || !host.canStart()) return;

    host.onStart();
    const dialog = { note, origin, kind: "checking" } satisfies Confirmation;
    confirmation = dialog;
    const read = await readDeletionSources(host.workspace(), campaign, path);

    if (confirmation !== dialog) return;

    if (Result.isFailure(read)) {
      reportError(dialog, read.error);

      return;
    }

    const sources = approveSources(read.value, (path) => host.pendingSource(path));

    const plan = planNoteDeletion(
      campaign,
      path,
      sources.map(({ snapshot }) => snapshot),
    );

    if (Result.isFailure(plan)) reportError(dialog, plan.error);
    else
      confirmation = {
        note,
        origin,
        kind: "preview",
        approval: { preview: plan.value, sources, campaign },
      };
  }

  async function confirm() {
    const dialog = confirmation;

    if (dialog?.kind !== "preview" || dialog.approval.preview.occurrences.length) return;

    confirmation = { note: dialog.note, origin: dialog.origin, kind: "deleting" };
    const result = await commitNoteDeletion(host, dialog.approval);

    if (Result.isFailure(result)) reportError(dialog, result.error);
    else {
      dismissedOrigin = undefined;
      confirmation = undefined;
      host.onDelete(result.value.target);
    }
  }

  function dismiss() {
    if (!confirmation || confirmation.kind === "deleting") return;

    dismissedOrigin = confirmation.origin;
    confirmation = undefined;
    host.onDismiss();
  }

  function restoreRowFocus() {
    dismissedOrigin?.focus({ preventScroll: true });
    dismissedOrigin = undefined;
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
