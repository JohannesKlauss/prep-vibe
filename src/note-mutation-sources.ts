import { Result } from "@praha/byethrow";
import type { CampaignWorkspace, NotePath, Snapshot, WorkspaceHandle } from "./campaign-workspace";
import { firstBlockedDraft, type DraftTarget } from "./draft";

async function readMutationSnapshot(
  workspace: CampaignWorkspace,
  handle: WorkspaceHandle,
  path: NotePath,
) {
  try {
    const read = await workspace.readNote(handle, path);

    if (Result.isSuccess(read) && read.value.path === path) return read.value;
  } catch {
    // A failed adapter read still belongs to this catalog path.
  }
}

export async function settleMutationDrafts(
  drafts: readonly DraftTarget[],
  canSettle: (path: NotePath) => boolean,
) {
  return (
    drafts.find(({ path }) => !canSettle(path)) ??
    (await firstBlockedDraft(drafts, (draft) => draft.flush()))
  );
}

export async function readMutationSources(
  workspace: CampaignWorkspace,
  handle: WorkspaceHandle,
  paths: readonly NotePath[],
) {
  const snapshots: Snapshot[] = [];
  const missing: NotePath[] = [];
  const batchSize = 8;

  for (let index = 0; index < paths.length; index += batchSize) {
    const batch = paths.slice(index, index + batchSize);

    const read = await Promise.all(
      batch.map((path) => readMutationSnapshot(workspace, handle, path)),
    );

    read.forEach((snapshot, offset) => {
      if (snapshot) snapshots.push(snapshot);
      else missing.push(batch[offset]);
    });
  }

  return { snapshots, missing };
}

export function refreshMutationSources(
  workspace: CampaignWorkspace,
  handle: WorkspaceHandle,
  paths: readonly NotePath[],
  apply: (source: Snapshot) => void,
) {
  return readMutationSources(workspace, handle, paths).then(({ snapshots }) =>
    snapshots.forEach(apply),
  );
}
