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
  WorkspaceError,
  WorkspaceHandle,
} from "../workspace/campaign-workspace";

import { appendDraftEdit, settleSaveBatch, type DraftState, type DraftStatus } from "./draft-batch";

export type { DraftStatus } from "./draft-batch";

const saveDelayMs = 250;

export class NoteDraft {
  private state: DraftState;
  private saving?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private recovery?: Result.ResultAsync<void, RecoveryError>;
  private closing = false;

  constructor(
    private readonly workspace: CampaignWorkspace,
    private readonly handle: WorkspaceHandle,
    private path: NotePath,
    base: Revision,
    private readonly onStatus: (status: DraftStatus) => void,
    private readonly onDurable?: () => void,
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
    this.state = appendDraftEdit(this.state, step);

    if (this.state.kind === "blocked" && this.state.error.kind === "conflict") {
      void this.recover();
    }

    if (this.state.kind === "ready" && this.timer === undefined) {
      this.timer = setTimeout(() => void this.flush(), saveDelayMs);
    }
  }

  async retry() {
    if (this.state.kind === "blocked") {
      if (this.state.error.kind === "conflict") return;

      this.state = { kind: "ready", base: this.state.base, pending: this.state.pending };
    }

    await this.flush();
  }

  createAndLink(plan: TypedCreatePlan): Result.ResultAsync<CreateReceipt, WorkspaceError> {
    return Result.pipe(
      this.flushResult(),
      Result.inspect(() => this.finishRecovery()),
      Result.andThen(() => this.persistLinkedNote(plan)),
    );
  }

  private async persistLinkedNote(
    plan: TypedCreatePlan,
  ): Result.ResultAsync<CreateReceipt, WorkspaceError> {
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

  accept(revision: Revision) {
    this.state = { kind: "ready", base: revision, pending: [] };
    this.onDurable?.();
  }

  relocate(path: NotePath, revision: Revision) {
    this.path = path;
    this.accept(revision);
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
        await this.saving;
        continue;
      }

      if (state.kind === "blocked" || this.closing) {
        return false;
      }

      if (state.pending.length === 0) {
        return true;
      }

      this.state = { ...state, kind: "saving" };
      this.saving = Promise.resolve().then(() => this.save());
    }
  }

  async saveOrRecover(retry = false) {
    return Result.isSuccess(await this.saveOrRecoverResult(retry));
  }

  async saveOrRecoverResult(retry = false): Result.ResultAsync<void, WorkspaceError> {
    if (retry) await this.retry();

    const saved = await this.flushResult();

    if (Result.isSuccess(saved)) return saved;

    return (await this.recoverBeforeClose()) === "can-close" ? Result.succeed(undefined) : saved;
  }

  async recoverBeforeClose(): Promise<"can-close" | "keep-open"> {
    this.closing = true;
    clearTimeout(this.timer);
    this.timer = undefined;

    try {
      if (this.state.kind === "saving") {
        await this.saving;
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

      const outcome = await this.writeRecovery(batch);
      const coversPending = batch.base === this.state.base && batch.steps === this.state.pending;

      if (Result.isSuccess(outcome) && coversPending) this.onDurable?.();

      return outcome;
    })();

    this.recovery = recovery;

    return recovery;
  }

  private async writeRecovery(batch: DraftChanges): Result.ResultAsync<void, RecoveryError> {
    try {
      return await this.workspace.recoverDraft(batch);
    } catch {
      return Result.fail({
        kind: "write-failed",
        message: "Prep Vibe couldn’t make a local recovery copy.",
      });
    }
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

    if (this.state.kind !== "saving") return;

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

    const next = settleSaveBatch(this.state, batch, outcome);

    if (next.kind === "superseded") return;

    this.state = next.state;

    if (next.state.kind === "blocked") void this.recover();

    if (next.status.kind === "saved" && next.status.settled) this.onDurable?.();

    this.onStatus(next.status);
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
