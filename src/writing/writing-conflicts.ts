import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingReading } from "./reader/writing-reading";
import { writingRoomParent } from "../campaign/room-parents/writing-room-parent.svelte";
import { notePropertiesFromSnapshot, type NoteProperties } from "../campaign/notes/note-properties";
import { tick } from "svelte";
import { GoNavigation } from "./navigation/go-navigation";
import { NoteDraft, type DraftStatus } from "../drafts/draft";
import { draftRecovery, type AcceptedResolution } from "../drafts/draft-recovery";
import { type NoteFormat } from "../authoring/import/note-import";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import {
  type CampaignWorkspace,
  type ConflictChoice,
  type NotePath,
  type Snapshot,
} from "../workspace/campaign-workspace";

import type { NoteOpening, EditingSession, Editor } from "./writing-screen-types";

export type WritingConflictsHost = {
  readonly noteChooserOpen: boolean;
  readonly changingNotes: boolean;
  readonly going: boolean;
  readonly state: Pick<
    WritingScreenState,
    | "review"
    | "formatChoice"
    | "closeBlocked"
    | "savingAgain"
    | "campaign"
    | "closing"
    | "recoveredIntent"
    | "blockedMessage"
  >;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly editor: Editor | undefined;
  readonly recovery: ReturnType<typeof draftRecovery>;
  readonly actionableDraft: { draft: NoteDraft; status: DraftStatus } | undefined;
  readonly parentEdits: ReturnType<typeof writingRoomParent>["edits"];
  readonly tabSessions: TabSessions<EditingSession>;
  readonly session: EditingSession | undefined;
  readonly draftToRetry: NoteDraft | undefined;
  readonly retryBlocked: boolean;
  readonly draft: NoteDraft | undefined;
  readonly removeDeletedNote: (path: NotePath) => void;
  readonly discardConflictSession: (path: NotePath, opened?: EditingSession) => void;
  readonly reconcileProperties: (path: NotePath, properties: NoteProperties) => void;
  readonly snapshot: Snapshot | undefined;
  readonly reading: ReturnType<typeof writingReading<EditingSession>>;
  readonly workspace: CampaignWorkspace;
  readonly focusActiveTab: (focus?: boolean) => Promise<void>;
  readonly finishOpen: (pending: NoteOpening, format?: NoteFormat) => Promise<void>;
  readonly focusNote: () => Promise<void>;
};

export function writingConflicts(host: WritingConflictsHost) {
  function canShowDeferredConflict() {
    const switchingNotes = host.changingNotes || host.going;
    const decisionOpen = host.noteChooserOpen || host.state.review || host.state.formatChoice;
    const editorBusy = host.goNavigation.isReturning() || host.editor?.isComposing();

    return !switchingNotes && !decisionOpen && !editorBusy;
  }

  function showDeferredConflict() {
    if (!canShowDeferredConflict()) return;

    host.recovery.trackSave(host.actionableDraft?.status ?? { kind: "ready" });
    host.recovery.revealDeferred();
  }

  function handleSaveStatus(path: NotePath, opened: EditingSession, status: DraftStatus) {
    host.parentEdits.trackStatus(path, status);

    if (host.tabSessions.find(path) !== opened) {
      return;
    }

    opened.view.status = status;

    if (status.kind === "saved") {
      opened.view.recoveryWarning = status.recoveryWarning ?? "";
    }

    if (opened === host.session) {
      showDeferredConflict();
    }
  }

  function conflictDialogOpen() {
    return !!host.state.review || host.state.closeBlocked;
  }

  function canRefocusAfterRetry(retried: NoteDraft, trigger: Element | null) {
    if (conflictDialogOpen() || host.draft !== retried) return false;

    const focused = document.activeElement;

    return focused === document.body || focused === trigger;
  }

  async function retrySave() {
    const currentDraft = host.draftToRetry;

    const busy = host.state.savingAgain || host.retryBlocked;

    if (!currentDraft || busy) {
      return;
    }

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
      showDeferredConflict();
    }
  }

  function applyAcceptedConflict(
    path: NotePath,
    opened: EditingSession | undefined,
    resolution: AcceptedResolution,
  ) {
    host.state.blockedMessage = "";
    const parentChange = host.parentEdits.handles(path);
    host.parentEdits.finishResolution(path);

    if (resolution.kind === "deleted") {
      host.removeDeletedNote(path);
      host.discardConflictSession(path, opened);

      return;
    }

    host.reconcileProperties(path, notePropertiesFromSnapshot(resolution.snapshot));

    if (resolution.kind === "open") {
      host.discardConflictSession(path, opened);

      return;
    }

    if (opened) {
      opened.view.status = { kind: "ready" };
      opened.view.recoveryWarning = resolution.warning;

      if (!parentChange) opened.view.reading = undefined;
    }
  }

  function reviewContext() {
    const { campaign, review, closing, closeBlocked } = host.state;
    const cannotChoose = closing || closeBlocked;

    const hasReview = campaign && review;

    if (!hasReview || cannotChoose) return;

    return { handle: campaign.workspace, path: review.conflict.path };
  }

  function resolutionPresentation(path: NotePath, opened?: EditingSession) {
    const parentChange = host.parentEdits.handles(path);
    const background = parentChange && path !== host.snapshot?.path;
    const preview = parentChange && !background ? host.reading.position() : undefined;
    const intent = host.state.recoveredIntent ?? { mode: "replace", preserveGoReturn: true };
    const preferredFormat = parentChange ? opened?.format : intent.preferredFormat;

    return { background, preview, intent, preferredFormat };
  }

  async function chooseConflict(choice: ConflictChoice) {
    const context = reviewContext();

    if (!context) return;

    const { handle, path } = context;
    const opened = host.tabSessions.find(path);
    const presentation = resolutionPresentation(path, opened);
    const conflictDraft = opened?.draft ?? host.parentEdits.draftFor(path);
    let resolved: Extract<AcceptedResolution, { kind: "open" }> | undefined;

    const accepted = await host.recovery.choose(
      choice,
      {
        workspace: host.workspace,
        handle,
        active: conflictDraft ? { draft: conflictDraft, path } : undefined,
      },
      (resolution) => {
        applyAcceptedConflict(path, opened, resolution);

        if (resolution.kind === "open" && !presentation.background) resolved = resolution;
      },
    );

    if (!accepted) return;

    host.state.recoveredIntent = undefined;

    if (!resolved) {
      await host.focusActiveTab();

      return;
    }

    await presentResolution(resolved, path, presentation);
  }

  async function presentResolution(
    resolved: Extract<AcceptedResolution, { kind: "open" }>,
    path: NotePath,
    { preview, intent, preferredFormat }: ReturnType<typeof resolutionPresentation>,
  ) {
    await host.finishOpen({
      ...intent,
      snapshot: resolved.snapshot,
      warning: resolved.warning,
      preferredFormat,
      focusOnOpen: !preview,
    });

    if (preview) await host.reading.restore(path, preview);
  }

  function cancelRecovered() {
    if (host.parentEdits.recoveredPath)
      host.parentEdits.finishResolution(host.parentEdits.recoveredPath);
    host.recovery.dismissRecovered();
    host.state.recoveredIntent = undefined;
    void host.focusNote();
  }

  return { handleSaveStatus, showDeferredConflict, retrySave, cancelRecovered, chooseConflict };
}
