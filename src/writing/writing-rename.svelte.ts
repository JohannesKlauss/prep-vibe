import { Result } from "@praha/byethrow";
import { planNoteMove } from "../campaign/rename/note-move";
import { prepareRename } from "../campaign/rename/rename-note";
import type { DraftTarget } from "../drafts/draft";
import type {
  Campaign,
  CampaignWorkspace,
  NoteMove,
  NotePath,
  RenameError,
  RenameReceipt,
  RenameRequest,
  WorkspaceError,
} from "../workspace/campaign-workspace";

type Host = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  canStart(): boolean;
  onStart(): void;
  draftsToSettle(): Iterable<DraftTarget>;
  canSettle(path: NotePath): boolean;
  saveLayout(move?: NoteMove): boolean;
  applyReceipt(request: RenameRequest, receipt: RenameReceipt): void;
  errorMessage(error: WorkspaceError): string;
};

type RenameState =
  | { kind: "preparing" }
  | { kind: "committing" | "resume-required"; request: RenameRequest };

async function persistRename(workspace: CampaignWorkspace, request: RenameRequest) {
  try {
    return await workspace.renameNote(request);
  } catch {
    return Result.fail<RenameError>({
      kind: "resume-required",
      operationId: request.operationId,
      message: "Prep Vibe couldn’t confirm the rename. Press Enter to retry.",
    });
  }
}

export function writingRename(host: Host) {
  let state = $state.raw<RenameState>();

  async function commit(request: RenameRequest) {
    state = { kind: "committing", request };
    const workspace = host.workspace();
    let outcome = await persistRename(workspace, request);

    if (Result.isFailure(outcome) && outcome.error.kind === "resume-required") {
      outcome = await persistRename(workspace, request);
    }

    if (Result.isSuccess(outcome)) {
      host.applyReceipt(request, outcome.value);
      state = undefined;
      host.saveLayout();

      return Result.succeed(undefined);
    }

    if (outcome.error.kind === "resume-required") {
      state = { kind: "resume-required", request };

      return Result.fail({ message: outcome.error.message });
    }

    state = undefined;
    host.saveLayout();

    return Result.fail({ message: host.errorMessage(outcome.error.cause) });
  }

  async function prepareAndCommit(campaign: Campaign, move: NoteMove) {
    state = { kind: "preparing" };
    host.onStart();

    try {
      const request = await prepareRename(host.workspace(), campaign, move, {
        targets: [...host.draftsToSettle()],
        canSettle: (path) => host.canSettle(path),
      });

      if (Result.isFailure(request))
        return Result.fail({ message: host.errorMessage(request.error) });

      if (!host.saveLayout(request.value.move)) {
        return Result.fail({ message: "Prep Vibe couldn’t save the tab layout for this rename." });
      }

      return await commit(request.value);
    } finally {
      if (state?.kind === "preparing") state = undefined;
    }
  }

  async function renameNote(
    path: NotePath,
    title: string,
  ): Result.ResultAsync<void, { message: string }> {
    const busy = { message: "Finish the current action before renaming this note." };
    const pending = state;

    if (pending) {
      return pending.kind === "resume-required" && pending.request.move.from === path
        ? commit(pending.request)
        : Result.fail(busy);
    }

    const campaign = host.campaign();

    if (!campaign || !host.canStart()) return Result.fail(busy);

    const planned = planNoteMove(
      path,
      title,
      campaign.notes.map((note) => note.path),
    );

    return Result.pipe(
      planned,
      Result.mapError((error) => ({ message: host.errorMessage(error) })),
      Result.andThen((plan) =>
        plan.kind === "move" ? prepareAndCommit(campaign, plan.move) : Result.succeed(undefined),
      ),
    );
  }

  return {
    get active() {
      return !!state;
    },
    get unconfirmed() {
      return state?.kind === "resume-required";
    },
    get pendingMove() {
      return state?.kind === "committing" || state?.kind === "resume-required"
        ? state.request.move
        : undefined;
    },
    renameNote,
  };
}
