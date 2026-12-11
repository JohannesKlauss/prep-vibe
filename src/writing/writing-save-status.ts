import { tick } from "svelte";
import type { NotePath } from "../workspace/campaign-workspace";
import type { DraftStatus, NoteDraft } from "../drafts/draft";
import type { TabSessions } from "./note-tabs/note-tabs.svelte";
import type { EditingSession, Editor } from "./writing-screen-types";
import type { WritingScreenState } from "./writing-screen-state.svelte";
import type { noteParentEdits } from "../campaign/note-parents/note-parent-edits.svelte";

export type WritingSaveStatusHost = {
  readonly state: Pick<
    WritingScreenState,
    "savingAgain" | "closeBlocked" | "blockedMessage" | "cleanupWarnings"
  >;
  readonly editor: Editor | undefined;
  readonly tabSessions: TabSessions<EditingSession>;
  readonly session: EditingSession | undefined;
  readonly parentEdits: ReturnType<typeof noteParentEdits>;
  readonly draftToRetry: NoteDraft | undefined;
  readonly retryBlocked: boolean;
  readonly draft: NoteDraft | undefined;
};

export function writingSaveStatus(host: WritingSaveStatusHost) {
  function handleSaveStatus(path: NotePath, opened: EditingSession, status: DraftStatus) {
    host.parentEdits.trackStatus(opened.draft, status);

    if (host.tabSessions.find(path) !== opened) return;

    opened.view.status = status;

    if (status.kind === "saved") {
      opened.view.recoveryWarning = status.recoveryWarning ?? "";
      host.state.cleanupWarnings.delete(path);
    }

    if (opened === host.session || status.kind !== "failed") return;

    if (status.error.kind === "conflict") {
      host.state.blockedMessage = status.error.message;
    }
  }

  function canRefocusAfterRetry(retried: NoteDraft, trigger: Element | null) {
    const focused = document.activeElement;

    if (host.state.closeBlocked || host.draft !== retried) return false;

    return focused === document.body || focused === trigger;
  }

  async function retrySave() {
    const currentDraft = host.draftToRetry;

    if (!currentDraft || host.retryBlocked) return;

    const trigger = document.activeElement;
    host.state.savingAgain = true;
    await tick();
    host.editor?.focus();

    try {
      await currentDraft.retry();
      await tick();

      if (canRefocusAfterRetry(currentDraft, trigger)) host.editor?.focus();
    } finally {
      host.state.savingAgain = false;
    }
  }

  return { handleSaveStatus, retrySave };
}
