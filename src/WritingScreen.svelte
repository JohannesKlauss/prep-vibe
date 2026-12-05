<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { NavigationError } from "./go-command";
  import DraftDialogs from "./DraftDialogs.svelte";
  import NoteEditor from "./NoteEditor.svelte";
  import WritingDocument from "./WritingDocument.svelte";
  import WritingLayout from "./WritingLayout.svelte";
  import { writingGo } from "./writing-go.svelte";
  import type { EditorMenuAction } from "./editor-menu";
  import { writingDraftActions } from "./writing-draft-actions.svelte";
  import { subscribeToWritingMenu, type WritingMenuSubscriptions } from "./writing-menu";
  import { editingSession, type EditingSession } from "./editing-session.svelte";
  import { writingRecovery } from "./writing-recovery.svelte";
  import type { NoteFormat } from "./note-import";
  import { appUpdateControls } from "./app-update-controls.svelte";
  import { campaignBrowser } from "./campaign-browser.svelte";
  import { documentExit, type RequestExit } from "./document-exit.svelte";
  import type { AppUpdate } from "./tauri-update";
  import { type CampaignWorkspace, type DraftOpen, type EditStep } from "./campaign-workspace";

  type Props = WritingMenuSubscriptions & {
    workspace: CampaignWorkspace;
    appUpdate?: AppUpdate;
    requestExit?: RequestExit;
  };

  let { workspace, appUpdate, requestExit, ...menu }: Props = $props();

  let readingDocument = $state.raw<ReturnType<NoteEditor["readDocument"]>>();
  let noteError = $state("");
  let blockedMessage = $state("");
  let layout = $state<WritingLayout>();
  let documentPane: WritingDocument;

  const recovery = writingRecovery({
    get target() {
      if (!campaign || draftReviewBlocked) return;

      return { workspace, handle: campaign.workspace, active: activeDraft };
    },
    get interactionSettled() {
      return !goNavigation.isReturning() && !editor?.isComposing();
    },
    errorMessage,
    applyResolution(resolution) {
      noteOpening.applyConflictResolution(resolution);
      blockedMessage = "";
    },
    focusAfterConflict,
  });

  const review = $derived(recovery.review);
  const choosing = $derived(review?.kind === "choosing");
  const choiceError = $derived(review?.kind === "ready" ? (review.error ?? "") : "");
  const { showDeferredConflict } = recovery;

  const exit = documentExit({
    get closeUnavailable() {
      return opening || choosing || going;
    },
    get draft() {
      return draft;
    },
    get editor() {
      return editor;
    },
    get retainedReturnText() {
      return retainedReturnText;
    },
    get discardTarget() {
      return noteContext && { workspace: noteContext.campaign.workspace, path: noteContext.path };
    },
    get requestExit() {
      return requestExit;
    },
    showBlockedMessage: (message) => (blockedMessage = message),
    invalidateSelection: () => browser.invalidateSelection(),
  });

  const closing = $derived(exit.closing);
  const closeBlocked = $derived(exit.closeBlocked);
  const { flushBeforeLeaving } = exit;

  const browser = campaignBrowser({
    get workspace() {
      return workspace;
    },
    get navigationBlocked() {
      return leavingBlocked;
    },
    get closing() {
      return closing;
    },
    get selectedPath() {
      return snapshot?.path;
    },
    get overlayVisible() {
      return overlayVisible;
    },
    flushBeforeLeaving,
    resetDocument,
    focusDocument,
    closeOverlay,
    reselectNote,
    showSelectedDraft,
    showNoteError: (error) => (noteError = errorMessage(error)),
    focusSelectedNote,
    errorMessage,
  });

  const campaign = $derived(browser.campaign);
  const opening = $derived(browser.opening);

  const noteOpening = editingSession({
    get workspace() {
      return workspace;
    },
    get handle() {
      return campaign?.workspace;
    },
    onSaveStatus: recovery.handleSaveStatus,
    focusNoteOrFormat,
    clearPreview() {
      readingDocument = undefined;
    },
    onMountSession() {
      readingDocument = undefined;
      recovery.warning = "";
      draftActions.clearCreateError();
    },
    onRestoreSession(warning) {
      noteError = "";
      blockedMessage = "";
      recovery.warning = warning;
    },
    removeNote: browser.removeNote,
  });

  const session = $derived(noteOpening.session);
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  const formatChoice = $derived(noteOpening.formatChoice);

  const go = writingGo({
    activeSession: () => session,
    campaignHandle: () => campaign?.workspace,
    campaignWorkspace: () => workspace,
    recoveryWarning: () => recovery.warning,
    isAvailable: () => editorMenuAvailable && !opening && !savingAgain,
    usesNativeCommands: () => Boolean(menu.subscribeToGo),
    flushBeforeLeaving,
    showLinkedSnapshot,
    restoreParkedSession: noteOpening.restoreParkedSession,
    invalidateSelection: browser.invalidateSelection,
    showError: (error) => (noteError = error ? errorMessage(error) : ""),
    settleReturn,
  });

  const editor = $derived(go.editor);
  const going = $derived(go.running);
  const retainedReturnText = $derived(go.retainedText);
  const goNavigation = go.navigation;

  function showLinkedSnapshot(destination: Parameters<typeof noteOpening.openLinked>[0]) {
    noteError = "";
    blockedMessage = "";

    return noteOpening.openLinked(destination);
  }

  function focusNoteOrFormat() {
    if (formatChoice) {
      documentPane.focusFormat();
    } else {
      editor?.focus();
    }
  }

  function settleReturn(typingStayed: boolean) {
    if (typingStayed) {
      blockedMessage = "Return stopped. Your typing stayed in this note.";
    }

    showDeferredConflict();
  }

  const overlayVisible = $derived(layout?.isOverlayVisible() ?? false);
  const leavingBlocked = $derived(Boolean(closing || review || closeBlocked || going));
  const navigationBlocked = $derived(opening || leavingBlocked);
  const draftReviewBlocked = $derived(closing || closeBlocked);
  const noteActionsBlocked = $derived(opening || draftReviewBlocked || review);

  const editorMenuAvailable = $derived(
    !draftReviewBlocked && !readingDocument && !formatChoice && !overlayVisible && !review,
  );

  const canChooseFormat = $derived(!opening && !closing);

  const noteContext = $derived(
    campaign && snapshot ? { campaign, path: snapshot.path } : undefined,
  );

  const draftActions = writingDraftActions({
    get draft() {
      return draft;
    },
    get context() {
      return noteContext;
    },
    get createBlocked() {
      return Boolean(noteActionsBlocked);
    },
    get retryBlocked() {
      return draftReviewBlocked || going;
    },
    get refocusBlocked() {
      return Boolean(review || closeBlocked);
    },
    focusEditor: () => editor?.focus(),
    errorMessage,
    addNote: browser.addNote,
    onCreatedLink() {
      blockedMessage = "";
      recovery.warning = "";
    },
  });

  const savingAgain = $derived(draftActions.savingAgain);

  function resetDocument() {
    noteOpening.unmountEditor();
    goNavigation.clearReturn();
    readingDocument = undefined;
    noteOpening.clearFormatChoice();
    recovery.clearSaveNotices();
    draftActions.clearCreateError();
    noteError = "";
    blockedMessage = "";
    layout?.resetRail();
  }

  function editorInteractionPending() {
    return editor?.isCreating() || editor?.isComposing();
  }

  const installTransitionBlocked = $derived(navigationBlocked || formatChoice || savingAgain);

  const updates = appUpdateControls({
    getAppUpdate: () => appUpdate,
    isClosing: () => closing,
    revealInRail: () => layout?.revealRail() ?? false,
    closeOverlay,
    beginInstallation,
    flushForInstallation,
    finishInstallation: exit.finish,
  });

  function beginInstallation() {
    if (installTransitionBlocked || browser.selectingNote) return false;

    if (retainedReturnText || editorInteractionPending()) return false;

    exit.begin();

    return true;
  }

  async function flushForInstallation() {
    return (await flushBeforeLeaving()) && !review;
  }

  function appendEdit(step: EditStep, status: "pending" | "saved") {
    blockedMessage = "";

    if (status === "pending") {
      draft?.append(step);
    }

    goNavigation.recordEdit(step);
  }

  function errorMessage(error: NavigationError) {
    switch (error.kind) {
      case "conflict":
        return "This note changed outside Prep Vibe.";
      case "path-taken":
        return `“${error.path}” already exists. Edit the title to try again.`;
      default:
        return error.message;
    }
  }

  const activeDraft = $derived(session && { draft: session.draft, path: session.snapshot.path });

  function focusAfterConflict() {
    if (formatChoice) {
      documentPane.focusFormat();
    } else if (!snapshot) {
      documentPane.focus();
    } else {
      editor?.focus();
    }
  }

  function keepEditing() {
    exit.keepEditing();

    if (!review) {
      void tick().then(() => editor?.focus());
      void draft?.flush();
    }
  }

  async function toggleReading() {
    if (going || closing) {
      return;
    }

    if (editor?.isCreating()) {
      blockedMessage = "Wait for the new note to finish.";
    } else if (readingDocument) {
      readingDocument = undefined;
      await tick();
      editor?.focus();
    } else if (editor?.isComposing()) {
      blockedMessage = "Finish composing text before opening the preview.";
    } else {
      readingDocument = editor?.readDocument();
    }
  }

  async function chooseFormat(format: NoteFormat) {
    if (!formatChoice || !canChooseFormat) {
      return;
    }

    browser.invalidateSelection();

    if (noteOpening.chooseFormat(format)) {
      await tick();
      editor?.focus();
    }
  }

  function focusSelectedNote(wasOverlay: boolean, succeeded: boolean) {
    if (wasOverlay) layout?.hideRail();

    if (formatChoice) return tick().then(() => documentPane.focusFormat());

    if (!wasOverlay) return;

    return tick().then(() => {
      if (succeeded) editor?.focus();
      else documentPane.focus({ preventScroll: true });
    });
  }

  function showSelectedDraft(opened: DraftOpen) {
    goNavigation.clearReturn();
    noteError = "";
    blockedMessage = "";

    if (opened.kind === "needs-review") {
      noteOpening.hideFormatChoice();
      recovery.openRecovered(opened.conflict);
    } else {
      noteOpening.open(opened.snapshot);
    }
  }

  async function reselectNote(wasOverlay: boolean) {
    noteError = "";
    noteOpening.clearFormatChoice();

    if (wasOverlay) layout?.hideRail();
    await tick();
    editor?.focus();
  }

  function focusDocument(options?: FocusOptions) {
    documentPane.focus(options);
  }

  function closeOverlay() {
    return layout?.closeOverlay() ?? false;
  }

  function showBlockedEdit() {
    blockedMessage = "This edit would change hidden metadata. Edit that text in the Markdown file.";
  }

  function canEdit(opened: EditingSession) {
    return opened === session && !browser.choosingFolder && !closing && !review && !closeBlocked;
  }

  function dismissRetainedText() {
    goNavigation.dismissRetainedText();
    blockedMessage = "";
  }

  function applyEditorMenuAction(action: EditorMenuAction) {
    if (editorMenuAvailable) {
      goNavigation.interruptReturn();
      editor?.runMenuAction(action);
    }
  }

  onMount(() => {
    window.addEventListener("keydown", go.handleKey, true);

    const unsubscribeMenu = subscribeToWritingMenu(menu, {
      go: (command) => void goNavigation.run(command),
      openFolder: () => void browser.openFolder(),
      toggleRail: () => layout?.toggleRail(),
      close: () => void exit.closeApp(),
      checkUpdate: () => void updates.check("menu"),
      edit: applyEditorMenuAction,
    });

    void browser.restore().then(() => updates.check("launch"));

    return () => {
      window.removeEventListener("keydown", go.handleKey, true);
      unsubscribeMenu();
    };
  });
</script>

<WritingLayout
  bind:this={layout}
  {campaign}
  selectedPath={review?.conflict.path ?? formatChoice?.path ?? snapshot?.path}
  onSelect={browser.openNote}
  {updates}
  {focusDocument}
>
  <WritingDocument
    bind:this={documentPane}
    {workspace}
    {browser}
    {updates}
    {noteOpening}
    {draftActions}
    {go}
    {readingDocument}
    {noteError}
    {blockedMessage}
    recoveryWarning={recovery.warning}
    saveError={recovery.saveError}
    {closing}
    onEdit={appendEdit}
    onBlockedEdit={showBlockedEdit}
    onCompositionSettled={showDeferredConflict}
    {canEdit}
    onChooseFormat={chooseFormat}
    onToggleReading={toggleReading}
    onDismissRetainedText={dismissRetainedText}
  />
</WritingLayout>

<DraftDialogs
  conflict={review?.conflict}
  recovered={review?.origin === "recovered"}
  {choiceError}
  {choosing}
  {closeBlocked}
  onChoose={recovery.chooseConflict}
  onKeepEditing={keepEditing}
  onDiscard={() => exit.closeApp(true)}
/>
