import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  LineEnding,
  NotePath,
  Snapshot,
  WorkspaceError,
} from "../../workspace/campaign-workspace";
import type { DraftTarget, NoteDraft } from "../../drafts/draft";
import { stageSourceChanges } from "../../drafts/source-edits";
import { planNoteDeletion, stalePreview, unreadableNotes } from "./note-deletion";
import {
  newDeleteOperationId,
  type CleanupFailure,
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

type DraftSource = {
  draft: NoteDraft;
  markdownLf: string;
};

type ApprovedSource = {
  snapshot: Snapshot;
  draft?: NoteDraft;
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

type CleanupEdit = DeletionPreview["rewrites"][number];

type SourceText = Pick<Snapshot, "markdownLf" | "lineEndings">;

function planCleanup(before: Snapshot, changes: CleanupEdit["changes"]) {
  const { markdownLf, lineEndings } = stageSourceChanges(
    before,
    changes.map(({ fromUtf16: from, toUtf16: to, insertLf: insert }) => ({ from, to, insert })),
  );

  return { before, planned: { markdownLf, lineEndings }, changes };
}

type CleanupPlan = ReturnType<typeof planCleanup>;

function incompleteCleanup(error: WorkspaceError, fallback: string) {
  return { kind: "incomplete" as const, message: "message" in error ? error.message : fallback };
}

function cleanupError(error: WorkspaceError, plan: CleanupPlan) {
  return error.kind === "recovery-needed"
    ? { kind: "unconfirmed" as const, message: error.message, plan }
    : incompleteCleanup(error, "Prep Vibe couldn’t save a source note.");
}

function saveCleanup(
  workspace: DeletionWorkspace,
  handle: Campaign["workspace"],
  { path, changes }: CleanupEdit,
) {
  return Result.pipe(
    workspace.openDraft(handle, path),
    Result.mapError((error) => incompleteCleanup(error, "Prep Vibe couldn’t open a source note.")),
    Result.andThen(({ snapshot: source }) => {
      const plan = planCleanup(source, changes);

      return Result.pipe(
        workspace.saveDraft({
          workspace: handle,
          path,
          base: source.revision,
          steps: [{ changes }],
        }),
        Result.mapError((error) => cleanupError(error, plan)),
        Result.map(({ revision, recoveryWarning }): CommittedRewrite => ({
          snapshot: { path, revision, ...plan.planned },
          changes,
          recoveryWarning,
        })),
      );
    }),
  );
}

const persistedEnding: Record<LineEnding, string> = { lf: "\n", crlf: "\r\n", cr: "\r" };

function persistedText({ markdownLf, lineEndings }: SourceText) {
  const lines = markdownLf.split("\n");

  if (lineEndings.length !== lines.length - 1) return;

  for (const [index, ending] of lineEndings.entries()) lines[index] += persistedEnding[ending];

  return lines.join("");
}

function sameSource(actual: SourceText, expected: SourceText) {
  const persisted = persistedText(actual);

  return persisted !== undefined && persisted === persistedText(expected);
}

function observedCleanup(plan: CleanupPlan, actual: Snapshot | undefined) {
  if (!actual) return { kind: "unconfirmed" as const };

  if (actual.revision === plan.before.revision) {
    return {
      kind: sameSource(actual, plan.before) ? ("unchanged" as const) : ("unconfirmed" as const),
    };
  }

  if (!sameSource(actual, plan.planned)) return { kind: "unconfirmed" as const };

  // The native draft cache keeps the staged edit, even when disk decoding joins a CR and LF.
  const snapshot = { ...actual, ...plan.planned };

  return { kind: "saved" as const, rewrite: { snapshot, changes: plan.changes } };
}

type StoppedCleanup = Result.InferFailure<ReturnType<typeof saveCleanup>>;

type CleanupOutcome = Pick<CompletedDeletion, "rewrites" | "cleanupFailure">;

type CleanupProgress = {
  paths: readonly NotePath[];
  rewrites: readonly CommittedRewrite[];
};

function reconciledFailure(
  path: NotePath,
  remaining: readonly NotePath[],
): CleanupFailure | undefined {
  if (remaining.length) {
    return {
      kind: "interrupted",
      paths: remaining,
      message: `Prep Vibe verified the save for “${path}”.`,
    };
  }
}

async function reconcileStoppedCleanup(
  workspace: DeletionWorkspace,
  handle: Campaign["workspace"],
  failure: StoppedCleanup,
  { paths, rewrites }: CleanupProgress,
): Promise<CleanupOutcome> {
  if (failure.kind === "incomplete") {
    return { rewrites, cleanupFailure: { ...failure, paths } };
  }

  const attempted = failure.plan.before.path;
  const first = await readSnapshot(workspace, handle, attempted);
  const snapshot = first.snapshot ?? (await readSnapshot(workspace, handle, attempted)).snapshot;
  const observed = observedCleanup(failure.plan, snapshot);

  if (observed.kind === "saved") {
    return {
      rewrites: [...rewrites, observed.rewrite],
      cleanupFailure: reconciledFailure(attempted, paths.slice(1)),
    };
  }

  if (observed.kind === "unchanged") {
    const message = `Prep Vibe confirmed that “${attempted}” still has its original content.`;

    return { rewrites, cleanupFailure: { kind: "incomplete", paths, message } };
  }

  return {
    rewrites,
    cleanupFailure: { kind: "unconfirmed", attempted, paths, message: failure.message },
  };
}

async function cleanUpBacklinks(
  workspace: DeletionWorkspace,
  { campaign, preview }: Approval,
  receipt: DeleteReceipt,
): Promise<CompletedDeletion> {
  const rewrites: CommittedRewrite[] = [];

  for (const [index, edit] of preview.rewrites.entries()) {
    const saved = await saveCleanup(workspace, campaign.workspace, edit);

    if (Result.isFailure(saved)) {
      const paths = preview.rewrites.slice(index).map(({ path }) => path);

      const stopped = await reconcileStoppedCleanup(workspace, campaign.workspace, saved.error, {
        paths,
        rewrites,
      });

      return { receipt, ...stopped };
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
