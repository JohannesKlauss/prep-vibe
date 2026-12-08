import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
} from "../../workspace/campaign-workspace";
import { firstBlockedDraft, type DraftTarget, type NoteDraft } from "../../drafts/draft";
import { confirmDeletionReceipt } from "./deletion-commit-receipt";
import {
  planDeletionCommit,
  planNoteDeletion,
  stalePreview,
  unreadableNotes,
} from "./note-deletion";
import {
  newDeleteOperationId,
  type DeleteRestoreError,
  type DeletionPreview,
} from "./note-deletion-contract";

type DeletionWorkspace = Pick<CampaignWorkspace, "deletionCatalog" | "readNote" | "deleteNote">;

type PendingSource = { draft: NoteDraft; markdownLf: string };

type ApprovedSource = { snapshot: Snapshot; draft?: NoteDraft };

type Approval = {
  preview: DeletionPreview;
  sources: readonly ApprovedSource[];
  campaign: Campaign;
};

export type DeletionReview =
  | { occurrences: DeletionPreview["occurrences"]; approval?: undefined }
  | { occurrences: DeletionPreview["occurrences"]; approval: Approval };

export type DeletionHost = {
  campaign(): Campaign | undefined;
  workspace(): DeletionWorkspace;
  pendingSource(path: NotePath): PendingSource | undefined;
  draftsToSettle(): Iterable<DraftTarget>;
  canSettle(path: NotePath): boolean;
};

function catalogDifference(campaign: Campaign, paths: readonly NotePath[]) {
  const expected = new Set(campaign.notes.map(({ path }) => path));
  const actual = new Set(paths);

  return [
    ...[...actual].filter((path) => !expected.has(path)),
    ...[...expected].filter((path) => !actual.has(path)),
  ];
}

async function readSnapshot(
  workspace: DeletionWorkspace,
  handle: Campaign["workspace"],
  path: NotePath,
) {
  try {
    const read = await workspace.readNote(handle, path);

    if (Result.isSuccess(read) && read.value.path === path) return { path, snapshot: read.value };
  } catch {
    // A failed adapter read still belongs to this catalog path.
  }

  return { path };
}

async function readCatalogNotes(workspace: DeletionWorkspace, campaign: Campaign) {
  const sources: Snapshot[] = [];
  const unreadable: NotePath[] = [];
  const readLimit = 8;

  for (let index = 0; index < campaign.notes.length; index += readLimit) {
    const batch = await Promise.all(
      campaign.notes
        .slice(index, index + readLimit)
        .map(({ path }) => readSnapshot(workspace, campaign.workspace, path)),
    );

    for (const { path, snapshot } of batch) {
      if (snapshot) sources.push(snapshot);
      else unreadable.push(path);
    }
  }

  return unreadable.length ? Result.fail(unreadableNotes(unreadable)) : Result.succeed(sources);
}

function readDeletionSources(workspace: DeletionWorkspace, campaign: Campaign, target: NotePath) {
  function requireCurrentCatalog(paths: readonly NotePath[]) {
    const changed = catalogDifference(campaign, paths);

    return changed.length ? Result.fail(stalePreview(changed)) : Result.succeed();
  }

  return Result.pipe(
    workspace.deletionCatalog(campaign.workspace, target),
    Result.andThrough(requireCurrentCatalog),
    Result.andThen(() => readCatalogNotes(workspace, campaign)),
  );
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

export function prepareDeletion(host: DeletionHost, campaign: Campaign, target: NotePath) {
  const pending = new Map(campaign.notes.map(({ path }) => [path, host.pendingSource(path)]));

  function reviewSources(sources: readonly ApprovedSource[]) {
    return Result.pipe(
      planNoteDeletion(
        campaign,
        target,
        sources.map(({ snapshot }) => snapshot),
      ),
      Result.map((preview): DeletionReview =>
        preview.occurrences.some(({ kind }) => kind !== "inline-link")
          ? { occurrences: preview.occurrences }
          : { occurrences: preview.occurrences, approval: { preview, sources, campaign } },
      ),
    );
  }

  return Result.pipe(
    readDeletionSources(host.workspace(), campaign, target),
    Result.map((snapshots) => approveSources(snapshots, (path) => pending.get(path))),
    Result.andThen(reviewSources),
  );
}

async function settleDrafts(host: DeletionHost) {
  const drafts = [...host.draftsToSettle()];
  const composing = drafts.find(({ path }) => !host.canSettle(path));
  const blocked = composing ?? (await firstBlockedDraft(drafts, (draft) => draft.flush()));

  if (blocked) {
    return Result.fail<DeleteRestoreError>({
      kind: "write-failed",
      message: `Prep Vibe couldn’t finish saving “${blocked.path}”. Review its draft and try again.`,
    });
  }

  return Result.succeed();
}

export function commitNoteDeletion(host: DeletionHost, approval: Approval) {
  const { target } = approval.preview;

  function currentCampaign() {
    const campaign = host.campaign();

    return campaign?.workspace === approval.campaign.workspace &&
      campaign.notes.length === approval.sources.length
      ? Result.succeed(campaign)
      : Result.fail(stalePreview([target]));
  }

  function deleteFromCampaign(campaign: Campaign) {
    const workspace = host.workspace();

    return Result.pipe(
      readDeletionSources(workspace, campaign, target),
      Result.andThen((current) => {
        const approved = approval.sources.map(({ snapshot, draft }) =>
          draft ? { ...snapshot, revision: draft.savedRevision } : snapshot,
        );

        return Result.pipe(
          planDeletionCommit(approval.preview, approved, current),
          Result.andThen((plan) =>
            Result.pipe(
              workspace.deleteNote({
                ...plan,
                workspace: campaign.workspace,
                operationId: newDeleteOperationId(),
              }),
              Result.andThrough((receipt) => confirmDeletionReceipt(plan, current, receipt)),
            ),
          ),
        );
      }),
    );
  }

  return Result.pipe(
    settleDrafts(host),
    Result.andThen(currentCampaign),
    Result.andThen(deleteFromCampaign),
  );
}
