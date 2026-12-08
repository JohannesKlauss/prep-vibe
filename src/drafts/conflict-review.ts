import { Result } from "@praha/byethrow";
import type {
  Conflict,
  ConflictChoice,
  ConflictChoiceError,
  ConflictResolution,
  NotePath,
  Snapshot,
} from "../workspace/campaign-workspace";

export type ReviewSource = { conflict: Conflict; origin: "live" | "recovered" };

export type ConflictReview = ReviewSource &
  ({ kind: "ready"; error?: string } | { kind: "choosing" });

export type AcceptedResolution = (
  | { kind: "deleted"; path: NotePath }
  | { kind: "kept-live"; snapshot: Snapshot }
  | { kind: "open"; snapshot: Snapshot }
) & { warning: string };

export const unconfirmed = "Prep Vibe couldn’t confirm the selected version.";

export function forReview(review: ReviewSource, error?: string): ConflictReview {
  return { kind: "ready", conflict: review.conflict, origin: review.origin, error };
}

export type FailedChoicePlan =
  | { kind: "review"; review: ConflictReview }
  | { kind: "recover"; source: ReviewSource; reason: string };

export function reviewWithCopyStatus(source: ReviewSource, reason: string, available: boolean) {
  const status = available
    ? "A local recovery copy is available."
    : "Prep Vibe couldn’t make a local recovery copy.";

  return forReview(source, `${reason} ${status}`);
}

function conflictAfterFailure(source: ReviewSource, error: ConflictChoiceError) {
  if (error.kind !== "conflict") return { source, reason: error.message };

  if (error.conflict.path !== source.conflict.path) {
    return { source, reason: "This note changed outside Prep Vibe." };
  }

  return {
    source: { ...source, conflict: error.conflict },
    reason: "The external version changed again. Review it before choosing.",
  };
}

export function planFailedChoice(
  source: ReviewSource,
  error: ConflictChoiceError,
  hasPreviousCopy: boolean,
): FailedChoicePlan {
  if (error.kind === "unconfirmed") {
    return { kind: "review", review: forReview(source, error.message) };
  }

  const { source: next, reason } = conflictAfterFailure(source, error);

  return source.origin === "recovered" || hasPreviousCopy
    ? { kind: "review", review: reviewWithCopyStatus(next, reason, true) }
    : { kind: "recover", source: next, reason };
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

export function planResolution(
  path: NotePath,
  resolution: ConflictResolution,
  choice: ConflictChoice,
  hasLiveDraft: boolean,
): AcceptedResolution {
  const { snapshot } = resolution;
  const warning = recoveryWarning(resolution, choice);

  if (!snapshot) {
    return { kind: "deleted", path, warning };
  }

  if (resolution.choice === "prep-vibe" && hasLiveDraft) {
    return { kind: "kept-live", snapshot, warning };
  }

  return { kind: "open", snapshot, warning };
}

export function confirmReviewedPath(path: NotePath, resolution: ConflictResolution) {
  return resolution.snapshot && resolution.snapshot.path !== path
    ? Result.fail({ kind: "unconfirmed", message: unconfirmed } as const)
    : Result.succeed(resolution);
}
