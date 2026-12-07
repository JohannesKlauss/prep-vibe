import { Result } from "@praha/byethrow";
import type { CampaignWorkspace, NotePath, Snapshot, WorkspaceHandle } from "./campaign-workspace";
import { firstBlockedDraft, type DraftTarget } from "./draft";

export async function readMutationSnapshot(
  workspace: CampaignWorkspace,
  handle: WorkspaceHandle,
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
  const read = await Promise.all(
    paths.map((path) => readMutationSnapshot(workspace, handle, path)),
  );

  return read.flatMap(({ snapshot }) => (snapshot ? [snapshot] : []));
}

export function refreshMutationSources(
  workspace: CampaignWorkspace,
  handle: WorkspaceHandle,
  paths: readonly NotePath[],
  apply: (source: Snapshot) => void,
) {
  return readMutationSources(workspace, handle, paths).then((sources) => sources.forEach(apply));
}
