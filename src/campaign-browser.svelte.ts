import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { tick } from "svelte";
import {
  chooseCampaign,
  restoreLastCampaign,
  selectNote,
  type Campaign,
  type CampaignWorkspace,
  type DraftOpen,
  type NoteEntry,
  type NotePath,
  type OpenOutcome,
  type WorkspaceError,
} from "./campaign-workspace";

type CampaignBrowserHost = {
  readonly workspace: CampaignWorkspace;
  readonly navigationBlocked: boolean;
  readonly closing: boolean;
  readonly selectedPath?: NotePath;
  readonly overlayVisible: boolean;
  flushBeforeLeaving(): Promise<boolean>;
  resetDocument(): void;
  focusDocument(): void;
  closeOverlay(): boolean;
  reselectNote(wasOverlay: boolean): Promise<void>;
  showSelectedDraft(opened: DraftOpen): void;
  showNoteError(error: WorkspaceError): void;
  focusSelectedNote(wasOverlay: boolean, succeeded: boolean): Promise<void> | undefined;
  errorMessage(error: WorkspaceError): string;
};

function restoreFocus(previous: Element | null) {
  if (previous instanceof HTMLElement && previous.isConnected) {
    previous.focus({ preventScroll: true });
  }
}

export function campaignBrowser(host: CampaignBrowserHost) {
  let campaign = $state<Campaign>();
  let opening = $state(true);
  let choosingFolder = false;
  let folderError = $state("");
  let noteRequest = 0;
  let noteTransitions = 0;

  function invalidateSelection() {
    noteRequest += 1;
  }

  function setCampaign(opened: Campaign) {
    invalidateSelection();
    campaign = opened;
    host.resetDocument();
  }

  async function restore() {
    const outcome = await restoreLastCampaign(host.workspace);

    if (Result.isFailure(outcome)) {
      folderError = host.errorMessage(outcome.error);
    } else if (Option.isSome(outcome.value)) {
      setCampaign(outcome.value.value);
    }

    opening = false;
  }

  async function openFolder() {
    if (opening || host.navigationBlocked) return;

    const focused = document.activeElement;
    opening = true;
    invalidateSelection();

    if (!(await host.flushBeforeLeaving())) {
      opening = false;
      host.closeOverlay();

      return;
    }

    choosingFolder = true;
    const outcome = await chooseCampaign(host.workspace);
    choosingFolder = false;
    opening = false;
    await showFolderOutcome(outcome, focused);
  }

  async function showFolderOutcome(outcome: OpenOutcome, focused: Element | null) {
    if (Result.isFailure(outcome)) {
      folderError = host.errorMessage(outcome.error);

      if (host.closeOverlay()) return;
    } else if (Option.isSome(outcome.value)) {
      folderError = "";
      setCampaign(outcome.value.value);
      await tick();
      host.focusDocument();

      return;
    }

    await tick();
    restoreFocus(focused);
  }

  function selectionIsCurrent(request: number) {
    return request === noteRequest && !host.closing;
  }

  async function showSelection(
    current: Campaign,
    path: NotePath,
    request: number,
    wasOverlay: boolean,
  ) {
    const outcome = await selectNote(host.workspace, current, path);

    if (!selectionIsCurrent(request)) return;

    if (Result.isFailure(outcome)) {
      host.showNoteError(outcome.error);
    } else {
      const saved = await host.flushBeforeLeaving();

      if (!selectionIsCurrent(request)) return;

      if (saved) host.showSelectedDraft(outcome.value);
    }

    return host.focusSelectedNote(wasOverlay, Result.isSuccess(outcome));
  }

  async function openNote(path: NotePath) {
    if (opening || host.navigationBlocked) return;

    if (!campaign) return;

    noteTransitions += 1;
    const request = ++noteRequest;
    const wasOverlay = host.overlayVisible;

    try {
      if (path === host.selectedPath) {
        await host.reselectNote(wasOverlay);
      } else {
        await showSelection(campaign, path, request, wasOverlay);
      }
    } finally {
      noteTransitions -= 1;
    }
  }

  function addNote(note: NoteEntry) {
    if (campaign) campaign = { ...campaign, notes: [...campaign.notes, note] };
  }

  function removeNote(path: NotePath) {
    if (campaign) {
      campaign = { ...campaign, notes: campaign.notes.filter((note) => note.path !== path) };
    }
  }

  return {
    get campaign() {
      return campaign;
    },
    get opening() {
      return opening;
    },
    get choosingFolder() {
      return choosingFolder;
    },
    get folderError() {
      return folderError;
    },
    get selectingNote() {
      return noteTransitions > 0;
    },
    addNote,
    removeNote,
    restore,
    openFolder,
    openNote,
    invalidateSelection,
  };
}
