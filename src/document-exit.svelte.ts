import type { DraftChanges } from "./campaign-workspace";
import type { NoteDraft } from "./draft";

type DiscardDraft = Pick<DraftChanges, "workspace" | "path">;

export type RequestExit = (discard?: DiscardDraft) => Promise<void>;

type DocumentExitHost = {
  readonly closeUnavailable: boolean;
  readonly draft?: NoteDraft;
  readonly editor?: { isCreating(): boolean; isComposing(): boolean };
  readonly retainedReturnText: string;
  readonly discardTarget?: DiscardDraft;
  readonly requestExit?: RequestExit;
  showBlockedMessage(message: string): void;
  invalidateSelection(): void;
};

const waitForCreation = "Wait for the new note to finish.";
const finishComposing = "Finish composing text before leaving this note.";

export function documentExit(host: DocumentExitHost) {
  let closing = $state(false);
  let closeBlocked = $state(false);

  function begin() {
    closing = true;
  }

  function finish() {
    closing = false;
  }

  function keepEditing() {
    closeBlocked = false;
  }

  function showBlock(message: string) {
    host.showBlockedMessage(message);

    return false;
  }

  function compositionSettled() {
    return host.editor?.isComposing() ? showBlock(finishComposing) : true;
  }

  async function flushBeforeLeaving() {
    if (host.editor?.isCreating()) return showBlock(waitForCreation);

    if (!compositionSettled()) return false;

    const saved = await host.draft?.flush();

    if (!compositionSettled()) return false;

    return saved !== false && !host.editor?.isCreating();
  }

  function closeBlock(discard: boolean) {
    if (host.retainedReturnText) return "Copy or dismiss the retained typing before closing.";

    if (host.editor?.isCreating()) return waitForCreation;

    if (!discard && host.editor?.isComposing()) {
      return "Finish composing text before closing this note.";
    }
  }

  function canClose(discard: boolean) {
    if (closing || host.closeUnavailable) return false;

    if (closeBlocked && !discard) return false;

    const message = closeBlock(discard);

    return message ? showBlock(message) : true;
  }

  async function closeApp(discard = false) {
    const request = host.requestExit;

    if (!request || !canClose(discard)) return;

    begin();
    host.invalidateSelection();

    try {
      if (discard) {
        const target = host.discardTarget;

        if (target) await request(target);
        else await request();
      } else if ((await host.draft?.recoverBeforeClose()) === "keep-open") {
        closeBlocked = true;
      } else {
        await request();
      }
    } finally {
      finish();
    }
  }

  return {
    get closing() {
      return closing;
    },
    get closeBlocked() {
      return closeBlocked;
    },
    begin,
    finish,
    flushBeforeLeaving,
    closeApp,
    keepEditing,
  };
}
