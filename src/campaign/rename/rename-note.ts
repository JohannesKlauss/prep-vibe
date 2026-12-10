import { Result } from "@praha/byethrow";
import { firstBlockedDraft, type DraftTarget } from "../../drafts/draft";
import type {
  Campaign,
  CampaignWorkspace,
  NoteMove,
  NotePath,
  RenameRequest,
  Snapshot,
  WorkspaceError,
} from "../../workspace/campaign-workspace";
import { planReferenceRewrites } from "./reference-rewrites";

type RenameWorkspace = Pick<CampaignWorkspace, "listReferenceSources" | "readNote">;

type DraftSettlement = {
  targets: readonly DraftTarget[];
  canSettle: (path: NotePath) => boolean;
};

function unavailableSource(path: NotePath): WorkspaceError {
  return { kind: "note-unavailable", message: `Prep Vibe couldn’t read “${path}”.` };
}

async function readSources(workspace: RenameWorkspace, campaign: Campaign) {
  const listed = await workspace.listReferenceSources(campaign.workspace);

  if (Result.isFailure(listed)) return listed;

  const snapshots: Snapshot[] = [];

  for (const path of listed.value) {
    const saved = await workspace.readNote(campaign.workspace, path);

    if (Result.isFailure(saved) || saved.value.path !== path) {
      return Result.fail(unavailableSource(path));
    }

    snapshots.push(saved.value);
  }

  return Result.succeed(snapshots);
}

async function settleDrafts({ targets, canSettle }: DraftSettlement) {
  const blocked = targets.find(({ path }) => !canSettle(path));
  const unsaved = blocked ?? (await firstBlockedDraft(targets, (draft) => draft.flush()));

  return unsaved
    ? Result.fail<WorkspaceError>({
        kind: "write-failed",
        message: `Finish editing and save “${unsaved.path}” before renaming this note.`,
      })
    : Result.succeed();
}

export function prepareRename(
  workspace: RenameWorkspace,
  campaign: Campaign,
  move: NoteMove,
  drafts: DraftSettlement,
) {
  function planRewrites(sources: readonly Snapshot[]) {
    const source = sources.find(({ path }) => path === move.from);

    if (!source) return Result.fail(unavailableSource(move.from));

    return Result.pipe(
      planReferenceRewrites(move, sources),
      Result.map((rewrites): RenameRequest => ({
        workspace: campaign.workspace,
        operationId: crypto.randomUUID(),
        move,
        base: source.revision,
        rewrites,
      })),
    );
  }

  return Result.pipe(
    settleDrafts(drafts),
    Result.andThen(() => readSources(workspace, campaign)),
    Result.andThen(planRewrites),
  );
}
