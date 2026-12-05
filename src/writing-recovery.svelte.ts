import { tick } from "svelte";
import type { ConflictChoice } from "./campaign-workspace";
import type { DraftStatus } from "./draft";
import { draftRecovery, type AcceptedResolution, type ConflictReview } from "./draft-recovery";
import type { NavigationError } from "./go-command";

type ConflictTarget = Parameters<ReturnType<typeof draftRecovery>["choose"]>[1];

type WritingRecoveryHost = {
  readonly target?: ConflictTarget;
  readonly interactionSettled: boolean;
  errorMessage(error: NavigationError): string;
  applyResolution(resolution: AcceptedResolution): void;
  focusAfterConflict(): void;
};

export function writingRecovery(host: WritingRecoveryHost) {
  let review = $state.raw<ConflictReview>();
  let warning = $state("");
  let saveError = $state("");

  const recovery = draftRecovery((current) => {
    review = current;
  });

  function showDeferredConflict() {
    if (host.interactionSettled) recovery.revealDeferred();
  }

  function handleSaveStatus(status: DraftStatus) {
    const error = recovery.trackSave(status);
    saveError = error ? host.errorMessage(error) : "";

    if (status.kind === "saved") warning = status.recoveryWarning ?? "";

    showDeferredConflict();
  }

  async function chooseConflict(choice: ConflictChoice) {
    const target = host.target;

    if (!target) return;

    const accepted = await recovery.choose(choice, target, (resolution) => {
      host.applyResolution(resolution);
      warning = resolution.warning;
    });

    if (accepted) {
      await tick();
      host.focusAfterConflict();
    }
  }

  return {
    get review() {
      return review;
    },
    get warning() {
      return warning;
    },
    set warning(message: string) {
      warning = message;
    },
    get saveError() {
      return saveError;
    },
    clearSaveNotices() {
      saveError = "";
      warning = "";
    },
    openRecovered: recovery.openRecovered,
    showDeferredConflict,
    handleSaveStatus,
    chooseConflict,
  };
}
