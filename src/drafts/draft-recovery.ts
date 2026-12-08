import { Result } from "@praha/byethrow";
import type {
  CampaignWorkspace,
  Conflict,
  ConflictChoice,
  NotePath,
  WorkspaceHandle,
} from "../workspace/campaign-workspace";
import type { DraftStatus, NoteDraft } from "./draft";

import {
  confirmReviewedPath,
  forReview,
  planFailedChoice,
  planResolution,
  reviewWithCopyStatus,
  unconfirmed,
  type AcceptedResolution,
  type ConflictReview,
  type FailedChoicePlan,
  type ReviewSource,
} from "./conflict-review";

export type { AcceptedResolution, ConflictReview } from "./conflict-review";

type ActiveDraft = { path: NotePath; draft: NoteDraft };

type ConflictTarget = {
  workspace: CampaignWorkspace;
  handle: WorkspaceHandle;
  active?: ActiveDraft;
};

async function settleReviewDraft(review: ReviewSource, active?: ActiveDraft) {
  const copy = await active?.draft.finishRecovery();

  const draft =
    review.origin === "live" && active?.path === review.conflict.path ? active.draft : undefined;

  return { draft, hasPreviousCopy: !!draft && !!copy && Result.isSuccess(copy) };
}

async function reviewAfterFailure(plan: FailedChoicePlan, draft?: NoteDraft) {
  if (plan.kind === "review") return plan.review;

  const copy = await draft?.recover();

  return reviewWithCopyStatus(plan.source, plan.reason, !!copy && Result.isSuccess(copy));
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
      const { draft, hasPreviousCopy } = await settleReviewDraft(source, target.active);

      const outcome = await Result.pipe(
        target.workspace.applyConflictChoice(target.handle, conflict.id, choice),
        Result.andThen((receipt) => confirmReviewedPath(conflict.path, receipt)),
        Result.map((receipt) => planResolution(conflict.path, receipt, choice, !!draft)),
      );

      if (Result.isFailure(outcome)) {
        const plan = planFailedChoice(source, outcome.error, hasPreviousCopy);
        publish(await reviewAfterFailure(plan, draft));

        return false;
      }

      if (outcome.value.kind === "kept-live") draft?.accept(outcome.value.snapshot.revision);
      onAccepted(outcome.value);
      publish();

      return true;
    } catch {
      publish(forReview(source, `${unconfirmed} Try again.`));

      return false;
    }
  }

  return { trackSave, revealDeferred, openRecovered, dismissRecovered, choose };
}
