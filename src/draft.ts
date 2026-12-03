import { Result } from "@praha/byethrow";
import { Option } from "byenull";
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

type DraftState = {
  base: Revision;
  pending: EditStep[];
  inFlight: Option.Option<DraftChanges>;
};

function applySaveReceipt(state: DraftState, sent: DraftChanges, receipt: SaveReceipt) {
  state.pending.splice(0, sent.steps.length);
  state.base = receipt.revision;
  state.inFlight = Option.none();
}

const saveDelayMs = 250;

export class NoteDraft {
  private state: DraftState;
  private failure?: WorkspaceError;
  private timer?: ReturnType<typeof setTimeout>;
  private draining?: Promise<void>;

  constructor(
    private readonly workspace: CampaignWorkspace,
    private readonly handle: WorkspaceHandle,
    private readonly path: NotePath,
    base: Revision,
    private readonly onFailure: (error: WorkspaceError) => void,
  ) {
    this.state = { base, pending: [], inFlight: Option.none() };
  }

  append(step: EditStep) {
    this.state.pending.push(step);

    if (!this.failure && !this.draining && this.timer === undefined) {
      this.timer = setTimeout(() => void this.flush(), saveDelayMs);
    }
  }

  async flush(): Promise<boolean> {
    this.cancelTimer();

    if (this.failure) {
      return false;
    }

    while (this.state.pending.length && !this.failure) {
      this.draining ??= this.drain().finally(() => {
        this.draining = undefined;
      });
      await this.draining;
    }

    return this.failure === undefined;
  }

  private cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async drain() {
    while (this.state.pending.length) {
      const sent: DraftChanges = {
        workspace: this.handle,
        path: this.path,
        base: this.state.base,
        steps: this.state.pending.slice(),
      };

      this.state.inFlight = Option.some(sent);

      const result = await this.workspace.saveDraft(sent).catch(() =>
        Result.fail<WorkspaceError>({
          kind: "write-failed",
          message: "Prep Vibe couldn’t save this note. Your edits are still open.",
        }),
      );

      if (Result.isFailure(result)) {
        this.failure = result.error;
        this.state.inFlight = Option.none();
        this.onFailure(result.error);

        return;
      }

      if (Option.isSome(this.state.inFlight)) {
        applySaveReceipt(this.state, this.state.inFlight.value, result.value);
      }
    }
  }
}
