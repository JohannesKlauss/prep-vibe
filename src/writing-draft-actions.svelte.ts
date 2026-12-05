import { Result } from "@praha/byethrow";
import { tick } from "svelte";
import type { CreatePlan, NoteEntry } from "./campaign-workspace";
import type { NoteDraft } from "./draft";
import type { NavigationError } from "./go-command";
import type { NoteContext } from "./pfm";

type WritingDraftHost = {
  readonly draft?: NoteDraft;
  readonly context?: NoteContext;
  readonly createBlocked: boolean;
  readonly retryBlocked: boolean;
  readonly refocusBlocked: boolean;
  errorMessage(error: NavigationError): string;
  addNote(note: NoteEntry): void;
  focusEditor(): void;
  onCreatedLink(): void;
};

export function writingDraftActions(host: WritingDraftHost) {
  let createError = $state("");
  let savingAgain = $state(false);

  function clearCreateError() {
    createError = "";
  }

  function showCreateError(error: NavigationError) {
    if (error.kind !== "conflict") {
      createError = host.errorMessage(error);
    }
  }

  async function createAndLink(plan: CreatePlan) {
    const draft = host.draft;

    if (!draft || host.createBlocked) return;

    if (!host.context) return;

    clearCreateError();
    const result = await draft.createAndLink(plan);

    if (Result.isFailure(result)) {
      showCreateError(result.error);

      return;
    }

    host.addNote({ path: result.value.path, title: plan.title });
    host.onCreatedLink();
    const context = host.context;

    return context && { plan, context };
  }

  function refocusAfterSave(draft: NoteDraft, trigger: Element | null) {
    if (host.refocusBlocked || host.draft !== draft) return;

    const focused = document.activeElement;

    if (focused === document.body || focused === trigger) host.focusEditor();
  }

  async function retrySave() {
    if (savingAgain || host.retryBlocked) return;

    const draft = host.draft;

    if (!draft) return;

    const trigger = document.activeElement;
    savingAgain = true;
    await tick();
    host.focusEditor();

    try {
      await draft.retry();
      await tick();
      refocusAfterSave(draft, trigger);
    } finally {
      savingAgain = false;
    }
  }

  return {
    get createError() {
      return createError;
    },
    get savingAgain() {
      return savingAgain;
    },
    clearCreateError,
    createAndLink,
    retrySave,
  };
}
