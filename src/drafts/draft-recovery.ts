import { Result } from "@praha/byethrow";
import type {
  CampaignWorkspace,
  Conflict,
  ConflictChoice,
  ConflictChoiceError,
  ConflictResolution,
  NotePath,
  Snapshot,
  WorkspaceHandle,
} from "../workspace/campaign-workspace";
import type { DraftStatus, NoteDraft } from "./draft";

type ReviewSource = { conflict: Conflict; origin: "live" | "recovered" };

export type ConflictReview = ReviewSource &
  ({ kind: "ready"; error?: string } | { kind: "choosing" });

type ActiveDraft = { path: NotePath; draft: NoteDraft };

type ConflictTarget = {
  workspace: CampaignWorkspace;
  handle: WorkspaceHandle;
  active?: ActiveDraft;
};

export type AcceptedResolution = (
  | { kind: "deleted"; path: NotePath }
  | { kind: "kept-live"; snapshot: Snapshot }
  | { kind: "open"; snapshot: Snapshot }
) & { warning: string };

type FailedChoice = {
  review: ReviewSource;
  error: ConflictChoiceError;
  draft?: NoteDraft;
  previousRecovery: Awaited<ReturnType<NoteDraft["finishRecovery"]>>;
};

const unconfirmed = "Prep Vibe couldn’t confirm the selected version.";

function forReview(review: ReviewSource, error?: string): ConflictReview {
  return { kind: "ready", conflict: review.conflict, origin: review.origin, error };
}

async function recoveryCopyAvailable(failed: FailedChoice) {
  if (failed.review.origin === "recovered") {
    return true;
  }

  if (failed.previousRecovery && Result.isSuccess(failed.previousRecovery)) {
    return true;
  }

  const recovery = await failed.draft?.recover();

  return !!recovery && Result.isSuccess(recovery);
}

async function reviewAfterFailure(failed: FailedChoice): Promise<ConflictReview> {
  const { review, error } = failed;

  if (error.kind === "unconfirmed") {
    return forReview(review, error.message);
  }

  const changed = error.kind === "conflict" ? error.conflict : undefined;
  const refreshed = changed?.path === review.conflict.path ? changed : undefined;

  const reason = refreshed
    ? "The external version changed again. Review it before choosing."
    : error.kind === "conflict"
      ? "This note changed outside Prep Vibe."
      : error.message;

  const recovery = (await recoveryCopyAvailable(failed))
    ? "A local recovery copy is available."
    : "Prep Vibe couldn’t make a local recovery copy.";

  return forReview({ ...review, conflict: refreshed ?? review.conflict }, `${reason} ${recovery}`);
}

function recoveryWarning(resolution: ConflictResolution, requested: ConflictChoice) {
  if (resolution.choice === requested) {
    return resolution.recoveryWarning ?? "";
  }

  const acknowledged =
    resolution.choice === "prep-vibe"
      ? "Prep Vibe already kept its version."
      : "Prep Vibe already kept the external version.";

  return resolution.recoveryWarning
    ? `${acknowledged} ${resolution.recoveryWarning}`
    : acknowledged;
}

function applyResolution(
  path: NotePath,
  resolution: ConflictResolution,
  choice: ConflictChoice,
  liveDraft?: NoteDraft,
): AcceptedResolution {
  const { snapshot } = resolution;
  const warning = recoveryWarning(resolution, choice);

  if (!snapshot) {
    return { kind: "deleted", path, warning };
  }

  if (resolution.choice === "prep-vibe" && liveDraft) {
    liveDraft.accept(snapshot.revision);

    return { kind: "kept-live", snapshot, warning };
  }

  return { kind: "open", snapshot, warning };
}

function matchingLiveDraft(review: ReviewSource, active?: ActiveDraft) {
  if (review.origin !== "live") {
    return undefined;
  }

  return active?.path === review.conflict.path ? active.draft : undefined;
}

export function draftRecovery(onReviewChange: (review: ConflictReview | undefined) => void) {
  let review: ConflictReview | undefined;
  let deferred: Conflict | undefined;

  function publish(next?: ConflictReview) {
    review = next;
    onReviewChange(review);
  }

  function trackSave(status: DraftStatus) {
    const error = status.kind === "failed" ? status.error : undefined;

    deferred = error?.kind === "conflict" ? error.conflict : undefined;

    return error?.kind === "conflict" ? undefined : error;
  }

  function revealDeferred() {
    if (deferred) {
      publish(forReview({ conflict: deferred, origin: "live" }));
      deferred = undefined;
    }
  }

  function openRecovered(conflict: Conflict) {
    publish(forReview({ conflict, origin: "recovered" }));
  }

  function dismissRecovered() {
    if (review?.kind === "ready" && review.origin === "recovered") {
      publish();
    }
  }

  async function choose(
    choice: ConflictChoice,
    target: ConflictTarget,
    onAccepted: (resolution: AcceptedResolution) => void,
  ) {
    if (review?.kind !== "ready") {
      return false;
    }

    const { conflict, origin } = review;
    const source = { conflict, origin };
    publish({ kind: "choosing", ...source });

    try {
      const currentRecovery = await target.active?.draft.finishRecovery();
      const draft = matchingLiveDraft(source, target.active);
      const previousRecovery = draft ? currentRecovery : undefined;

      const outcome = await target.workspace.applyConflictChoice(
        target.handle,
        conflict.id,
        choice,
      );

      if (Result.isFailure(outcome)) {
        publish(
          await reviewAfterFailure({
            review: source,
            error: outcome.error,
            draft,
            previousRecovery,
          }),
        );

        return false;
      }

      if (outcome.value.snapshot && outcome.value.snapshot.path !== conflict.path) {
        publish(forReview(source, unconfirmed));

        return false;
      }

      onAccepted(applyResolution(conflict.path, outcome.value, choice, draft));
      publish();

      return true;
    } catch {
      publish(forReview(source, `${unconfirmed} Try again.`));

      return false;
    }
  }

  return { trackSave, revealDeferred, openRecovered, dismissRecovered, choose };
}
