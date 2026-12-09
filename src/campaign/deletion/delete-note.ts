import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  EditStep,
  NotePath,
  Snapshot,
} from "../../workspace/campaign-workspace";
import type { DraftTarget, NoteDraft } from "../../drafts/draft";
import { stageSourceChanges } from "../../drafts/source-edits";
import { planNoteDeletion, stalePreview, unreadableNotes } from "./note-deletion";
import {
  newDeleteOperationId,
  type CommittedRewrite,
  type CompletedDeletion,
  type DeleteReceipt,
  type DeleteRestoreError,
  type DeletionPreview,
} from "./note-deletion-contract";

type DeletionWorkspace = Pick<
  CampaignWorkspace,
  "deletionCatalog" | "readNote" | "openDraft" | "deleteNote" | "saveDraft"
>;

type DeferredPreparation = { snapshot: Snapshot; step: EditStep };

type DraftSource = {
  draft: NoteDraft;
  markdownLf: string;
  preparation?: DeferredPreparation;
};

type ApprovedSource = {
  snapshot: Snapshot;
  draft?: NoteDraft;
  preparation?: DeferredPreparation;
};

type Approval = {
  preview: DeletionPreview;
  sources: readonly ApprovedSource[];
  campaign: Campaign;
};

export type DeletionReview =
  | { occurrences: DeletionPreview["occurrences"]; approval?: undefined }
  | { occurrences: DeletionPreview["occurrences"]; approval: Approval };

const cleanupKinds = new Set<DeletionPreview["occurrences"][number]["kind"]>([
  "inline-link",
  "reference-link",
  "reference-definition",
]);

export type DeletionHost = {
  workspace(): DeletionWorkspace;
  draftSource(path: NotePath): DraftSource | undefined;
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

function approveSources(snapshots: readonly Snapshot[], draftSource: DeletionHost["draftSource"]) {
  return snapshots.map((snapshot): ApprovedSource => {
    const opened = draftSource(snapshot.path);

    return opened
      ? {
          snapshot: { ...snapshot, markdownLf: opened.markdownLf },
          draft: opened.draft,
          preparation: opened.preparation,
        }
      : { snapshot };
  });
}

export function prepareDeletion(host: DeletionHost, campaign: Campaign, target: NotePath) {
  const drafts = new Map(campaign.notes.map(({ path }) => [path, host.draftSource(path)]));

  function reviewSources(sources: readonly ApprovedSource[]) {
    return Result.pipe(
      planNoteDeletion(
        campaign,
        target,
        sources.map(({ snapshot }) => snapshot),
      ),
      Result.map((preview): DeletionReview =>
        preview.occurrences.some(({ kind }) => !cleanupKinds.has(kind))
          ? { occurrences: preview.occurrences }
          : { occurrences: preview.occurrences, approval: { preview, sources, campaign } },
      ),
    );
  }

  return Result.pipe(
    readDeletionSources(host.workspace(), campaign, target),
    Result.map((snapshots) => approveSources(snapshots, (path) => drafts.get(path))),
    Result.andThen(reviewSources),
  );
}

async function settleDrafts(host: DeletionHost) {
  const drafts = [...host.draftsToSettle()];
  const composing = drafts.find(({ path }) => !host.canSettle(path));

  if (composing) {
    return Result.fail<DeleteRestoreError>({
      kind: "write-failed",
      message: `Finish editing “${composing.path}” before deleting this note.`,
    });
  }

  for (const { draft } of drafts) {
    const saved = await draft.flushResult();

    if (Result.isFailure(saved)) return saved;
  }

  return Result.succeed();
}

function saveCleanup(
  workspace: DeletionWorkspace,
  handle: Campaign["workspace"],
  { path, changes }: DeletionPreview["rewrites"][number],
  preparation?: DeferredPreparation,
) {
  return Result.pipe(
    workspace.openDraft(handle, path),
    Result.andThen(({ snapshot: source }) => {
      const { markdownLf, lineEndings } = stageSourceChanges(
        preparation?.snapshot ?? source,
        changes.map(({ fromUtf16: from, toUtf16: to, insertLf: insert }) => ({ from, to, insert })),
      );

      return Result.pipe(
        workspace.saveDraft({
          workspace: handle,
          path,
          base: source.revision,
          steps: preparation ? [preparation.step, { changes }] : [{ changes }],
        }),
        Result.map(({ revision }): CommittedRewrite => ({
          snapshot: { path, revision, markdownLf, lineEndings },
          changes,
        })),
      );
    }),
  );
}

async function cleanUpBacklinks(
  workspace: DeletionWorkspace,
  { campaign, preview, sources }: Approval,
  receipt: DeleteReceipt,
): Promise<CompletedDeletion> {
  const rewrites: CommittedRewrite[] = [];

  const preparations = new Map(
    sources.map(({ snapshot, preparation }) => [snapshot.path, preparation]),
  );

  for (const [index, edit] of preview.rewrites.entries()) {
    const saved = await saveCleanup(
      workspace,
      campaign.workspace,
      edit,
      preparations.get(edit.path),
    );

    if (Result.isFailure(saved)) {
      const paths = preview.rewrites.slice(index).map(({ path }) => path);

      const message =
        saved.error.kind === "conflict"
          ? saved.error.message
          : "Prep Vibe couldn’t save a source note.";

      return { receipt, rewrites, cleanupFailure: { paths, message } };
    }

    rewrites.push(saved.value);
  }

  return { receipt, rewrites };
}

export function commitNoteDeletion(host: DeletionHost, approval: Approval) {
  const workspace = host.workspace();

  function deleteTarget() {
    return workspace.deleteNote({
      target: approval.preview.target,
      workspace: approval.campaign.workspace,
      operationId: newDeleteOperationId(),
      observed: approval.sources.map(({ snapshot, draft }) => ({
        path: snapshot.path,
        revision: draft?.savedRevision ?? snapshot.revision,
      })),
      rewrites: [],
    });
  }

  return Result.pipe(
    settleDrafts(host),
    Result.andThen(deleteTarget),
    Result.andThen(async (receipt) =>
      Result.succeed(await cleanUpBacklinks(workspace, approval, receipt)),
    ),
  );
}
