import { SvelteMap } from "svelte/reactivity";
import type { Campaign, NotePath } from "../workspace/campaign-workspace";
import type { DraftTarget } from "../drafts/draft";
import type { SourceRange } from "../authoring/pfm/pfm";
import type { EditorGoState } from "./editor/note-editor";
import type { EditingSession } from "./writing-screen-types";

export class WritingScreenState {
  campaign = $state<Campaign>();
  commandHeld = $state(false);
  goState = $state.raw<EditorGoState>();
  readerJump = $state.raw<{ session: EditingSession; range: SourceRange }>();
  settlingSession = $state.raw<EditingSession>();
  tabFailure = $state.raw<{ path: NotePath; retry: () => void; sourceRequest?: number }>();
  exitBlocked = $state.raw<DraftTarget>();
  approvedDiscards = new Set<NotePath>();
  cleanupWarnings = new SvelteMap<NotePath, string>();
  opening = $state(true);
  folderError = $state("");
  noteError = $state("");
  createError = $state("");
  savingAgain = $state(false);
  closeBlocked = $state(false);
  blockedMessage = $state("");
  changingCampaign = false;
  closing = $state(false);
  exiting = false;
  #noteRequest = 0;
  get noteRequest() {
    return this.#noteRequest;
  }
  set noteRequest(request: number) {
    this.#noteRequest = request;

    const failedRequest = this.tabFailure?.sourceRequest;

    if (failedRequest !== undefined && failedRequest !== request) this.tabFailure = undefined;
  }

  noteTransitions = 0;
  documentPane!: HTMLElement;
  updateBlockedPath = $state<NotePath>();
}
