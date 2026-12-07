import { Result } from "@praha/byethrow";
import type {
  CampaignWorkspace,
  TypedCreatePlan,
  CreateReceipt,
  DraftChanges,
  EditStep,
  NotePath,
  RecoveryError,
  Revision,
  SaveOutcome,
  SaveReceipt,
  WorkspaceError,
  WorkspaceHandle,
} from "./campaign-workspace";

type DraftState =
  | { kind: "ready"; base: Revision; pending: readonly EditStep[] }
  | { kind: "saving"; base: Revision; pending: readonly EditStep[]; completion: Promise<void> }
  | { kind: "blocked"; base: Revision; pending: readonly EditStep[]; error: WorkspaceError };

export type DraftStatus =
  | { kind: "ready" }
  | { kind: "saved"; settled: boolean; recoveryWarning?: string }
  | { kind: "failed"; error: WorkspaceError };

function acknowledgeBatch(
  batch: DraftChanges,
  pending: readonly EditStep[],
  receipt: SaveReceipt,
): DraftState {
  return {
    kind: "ready",
    base: receipt.revision,
    pending: pending.slice(batch.steps.length),
  };
}

const saveDelayMs = 250;

export class NoteDraft {
  private state: DraftState;
  private timer?: ReturnType<typeof setTimeout>;
  private recovery?: Result.ResultAsync<void, RecoveryError>;
  private closing = false;

  constructor(
    private readonly workspace: CampaignWorkspace,
    private readonly handle: WorkspaceHandle,
    private readonly path: NotePath,
    base: Revision,
    private readonly onStatus: (status: DraftStatus) => void,
    private preparation?: EditStep,
  ) {
    this.state = { kind: "ready", base, pending: [] };
  }

  get hasPendingEdits() {
    return this.state.pending.length > 0;
  }

  get savedRevision() {
    return this.state.base;
  }

  append(step: EditStep) {
    const pending = this.preparation ? [this.preparation, step] : [...this.state.pending, step];
    this.preparation = undefined;
    this.state = { ...this.state, pending };

    if (this.state.kind === "blocked" && this.state.error.kind === "conflict") {
      // A composition can commit after the save reports a conflict. Review the committed text too.
      this.onStatus({ kind: "ready" });
      void this.retry();
    } else if (this.state.kind === "ready" && this.timer === undefined) {
      this.timer = setTimeout(() => void this.flush(), saveDelayMs);
    }
  }

  async retry() {
    if (this.state.kind === "blocked") {
      this.state = { kind: "ready", base: this.state.base, pending: this.state.pending };
    }

    await this.flush();
  }

  async createAndLink(plan: TypedCreatePlan): Result.ResultAsync<CreateReceipt, WorkspaceError> {
    const flushed = await this.flushResult();

    if (Result.isFailure(flushed)) {
      return flushed;
    }

    await this.recovery;

    try {
      const result = await this.workspace.createAndLink({
        operationId: crypto.randomUUID(),
        draft: this.changes(),
        plan,
      });

      if (Result.isSuccess(result)) {
        this.accept(result.value.revision);
      } else if (result.error.kind === "conflict") {
        this.state = { ...this.state, kind: "blocked", error: result.error };
        this.onStatus({ kind: "failed", error: result.error });
      }

      return result;
    } catch {
      return Result.fail({
        kind: "recovery-needed",
        message: "Prep Vibe couldn’t confirm the new note. Your query is still open.",
      });
    }
  }

  accept(revision: Revision, preparation?: EditStep) {
    this.preparation = preparation;
    this.state = { kind: "ready", base: revision, pending: [] };
  }

  finishRecovery() {
    return this.recovery;
  }

  async flushResult(): Result.ResultAsync<void, WorkspaceError> {
    if (await this.flush()) {
      return Result.succeed(undefined);
    }

    return Result.fail(
      this.state.kind === "blocked"
        ? this.state.error
        : { kind: "write-failed", message: "Prep Vibe couldn’t settle the draft’s edits." },
    );
  }

  async flush(): Promise<boolean> {
    while (true) {
      clearTimeout(this.timer);
      this.timer = undefined;
      const state = this.state;

      if (state.kind === "saving") {
        await state.completion;
        continue;
      }

      if (state.kind === "blocked" || this.closing) {
        return false;
      }

      if (state.pending.length === 0) {
        return true;
      }

      const completion = Promise.resolve().then(() => this.save());
      this.state = { ...state, kind: "saving", completion };
    }
  }

  async saveOrRecover(retry = false) {
    if (retry) await this.retry();

    return (await this.flush()) || (await this.recoverBeforeClose()) === "can-close";
  }

  async recoverBeforeClose(): Promise<"can-close" | "keep-open"> {
    this.closing = true;
    clearTimeout(this.timer);
    this.timer = undefined;

    try {
      if (this.state.kind === "saving") {
        await this.state.completion;
      }

      if (this.state.pending.length === 0) {
        return "can-close";
      }

      const outcome = await this.recover();

      return Result.isSuccess(outcome) ? "can-close" : "keep-open";
    } finally {
      this.closing = false;
    }
  }

  recover() {
    const batch = this.changes();
    const previous = this.recovery;

    const recovery = (async () => {
      await previous;

      try {
        return await this.workspace.recoverDraft(batch);
      } catch {
        return Result.fail<RecoveryError>({
          kind: "write-failed",
          message: "Prep Vibe couldn’t make a local recovery copy.",
        });
      }
    })();

    this.recovery = recovery;

    return recovery;
  }

  private changes(): DraftChanges {
    return {
      workspace: this.handle,
      path: this.path,
      base: this.state.base,
      steps: this.state.pending,
    };
  }

  private async save() {
    await this.recovery;

    while (this.state.kind === "saving") {
      const batch = this.changes();
      let outcome: SaveOutcome;

      try {
        outcome = await this.workspace.saveDraft(batch);
      } catch {
        outcome = Result.fail({
          kind: "write-failed",
          message: "Prep Vibe couldn’t save this note. Your edits are still open.",
        });
      }

      if (Result.isSuccess(outcome)) {
        this.state = acknowledgeBatch(batch, this.state.pending, outcome.value);
        this.onStatus({
          kind: "saved",
          settled: this.state.pending.length === 0,
          recoveryWarning: outcome.value.recoveryWarning,
        });

        return;
      }

      if (outcome.error.kind === "conflict" && batch.steps !== this.state.pending) {
        // The workspace keeps this note in conflict until a choice succeeds.
        continue;
      }

      this.state = {
        kind: "blocked",
        base: batch.base,
        pending: this.state.pending,
        error: outcome.error,
      };
      void this.recover();
      this.onStatus({ kind: "failed", error: outcome.error });

      return;
    }
  }
}

export type DraftTarget = { path: NotePath; draft: NoteDraft };

export async function firstBlockedDraft(
  targets: Iterable<DraftTarget>,
  settle: (draft: NoteDraft) => Promise<boolean>,
  skipped: ReadonlySet<NotePath> = new Set(),
) {
  const visited = new Set<NoteDraft>();

  for (const target of targets) {
    if (visited.has(target.draft) || skipped.has(target.path)) continue;

    visited.add(target.draft);

    if (!(await settle(target.draft))) return target;
  }
}
