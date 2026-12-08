import { Result } from "@praha/byethrow";
import type {
  DraftChanges,
  EditStep,
  Revision,
  SaveOutcome,
  WorkspaceError,
} from "../workspace/campaign-workspace";

type Batch = Pick<DraftChanges, "base" | "steps">;

type PendingDraft = { base: Revision; pending: readonly EditStep[] };

type Ready = PendingDraft & { kind: "ready" };

type Blocked = PendingDraft & { kind: "blocked"; error: WorkspaceError };

export type DraftState = Ready | Blocked | (PendingDraft & { kind: "saving" });

export type DraftStatus =
  | { kind: "ready" }
  | { kind: "saved"; settled: boolean; recoveryWarning?: string }
  | { kind: "failed"; error: WorkspaceError };

type SaveDecision =
  | { kind: "retry" }
  | { kind: "superseded" }
  | { kind: "settled"; state: Ready | Blocked; status: DraftStatus };

export function appendDraftEdit(
  state: DraftState,
  step: EditStep,
  preparation?: EditStep,
): DraftState {
  const pending = preparation ? [...state.pending, preparation, step] : [...state.pending, step];

  return { ...state, pending };
}

function containsSentBatch(current: PendingDraft, sent: Batch) {
  return (
    current.base === sent.base && sent.steps.every((step, index) => current.pending[index] === step)
  );
}

export function settleSaveBatch(
  current: DraftState,
  sent: Batch,
  outcome: SaveOutcome,
): SaveDecision {
  if (current.kind !== "saving" || !containsSentBatch(current, sent)) return { kind: "superseded" };

  if (Result.isSuccess(outcome)) {
    const pending = current.pending.slice(sent.steps.length);

    return {
      kind: "settled",
      state: { kind: "ready", base: outcome.value.revision, pending },
      status: {
        kind: "saved",
        settled: pending.length === 0,
        recoveryWarning: outcome.value.recoveryWarning,
      },
    };
  }

  if (outcome.error.kind === "conflict" && current.pending.length > sent.steps.length) {
    return { kind: "retry" };
  }

  return {
    kind: "settled",
    state: { kind: "blocked", base: sent.base, pending: current.pending, error: outcome.error },
    status: { kind: "failed", error: outcome.error },
  };
}
