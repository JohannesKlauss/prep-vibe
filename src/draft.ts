import { Result } from "@praha/byethrow";
import type {
  CampaignWorkspace,
  DraftChanges,
  EditStep,
  NotePath,
  Revision,
  SaveReceipt,
  WorkspaceError,
  WorkspaceHandle,
} from "./campaign-workspace";

type SavingDraft = {
  kind: "saving";
  batch: DraftChanges;
  pending: readonly EditStep[];
  completion: Promise<void>;
};

type DraftState =
  | { kind: "ready"; base: Revision; pending: readonly EditStep[] }
  | SavingDraft
  | { kind: "blocked"; base: Revision; pending: readonly EditStep[]; error: WorkspaceError };

function applySaveOutcome(
  state: SavingDraft,
  outcome: Result.Result<SaveReceipt, WorkspaceError>,
): Exclude<DraftState, SavingDraft> {
  if (Result.isFailure(outcome)) {
    return {
      kind: "blocked",
      base: state.batch.base,
      pending: [...state.batch.steps, ...state.pending],
      error: outcome.error,
    };
  }

  return { kind: "ready", base: outcome.value.revision, pending: state.pending };
}

const saveDelayMs = 250;

export class NoteDraft {
  private state: DraftState;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly workspace: CampaignWorkspace,
    private readonly handle: WorkspaceHandle,
    private readonly path: NotePath,
    base: Revision,
    private readonly onFailure: (error: WorkspaceError) => void,
    private preparation?: EditStep,
  ) {
    this.state = { kind: "ready", base, pending: [] };
  }

  append(step: EditStep) {
    const pending = this.preparation ? [this.preparation, step] : [...this.state.pending, step];
    this.preparation = undefined;
    this.state = { ...this.state, pending };

    if (this.state.kind === "ready" && this.timer === undefined) {
      this.timer = setTimeout(() => void this.flush(), saveDelayMs);
    }
  }

  async flush(): Promise<boolean> {
    while (true) {
      clearTimeout(this.timer);
      this.timer = undefined;
      const state = this.state;

      if (state.kind === "blocked") {
        return false;
      }

      if (state.kind === "saving") {
        await state.completion;
        continue;
      }

      if (state.pending.length === 0) {
        return true;
      }

      const batch: DraftChanges = {
        workspace: this.handle,
        path: this.path,
        base: state.base,
        steps: state.pending,
      };

      const completion = Promise.resolve().then(() => this.save(batch));
      this.state = { kind: "saving", batch, pending: [], completion };
    }
  }

  private async save(batch: DraftChanges) {
    let outcome: Result.Result<SaveReceipt, WorkspaceError>;

    try {
      outcome = await this.workspace.saveDraft(batch);
    } catch {
      outcome = Result.fail({
        kind: "write-failed",
        message: "Prep Vibe couldn’t save this note. Your edits are still open.",
      });
    }

    const state = this.state;

    if (state.kind === "saving" && state.batch === batch) {
      const next = applySaveOutcome(state, outcome);
      this.state = next;

      if (next.kind === "blocked") {
        this.onFailure(next.error);
      }
    }
  }
}
