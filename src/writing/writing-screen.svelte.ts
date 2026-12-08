import { writingTabs, type WritingTabsHost } from "./writing-tabs";
import { writingNoteOpening, type WritingNoteOpeningHost } from "./writing-note-opening.svelte";
import { writingConflicts, type WritingConflictsHost } from "./writing-conflicts";
import { writingWorkspace, type WritingWorkspaceHost } from "./writing-workspace";
import { writingInput, type WritingInputHost } from "./writing-input";
import { writingFocus, type WritingFocusHost } from "./writing-focus";
import { writingNoteMutations, type WritingNoteMutationsHost } from "./writing-note-mutations";
import { WritingScreenState } from "./writing-screen-state.svelte";
import { writingNewNote } from "../campaign/creation/writing-new-note.svelte";
import { writingDeletion } from "../campaign/deletion/writing-deletion.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { writingReading } from "./reader/writing-reading";
import { writingRoomParent } from "../campaign/room-parents/writing-room-parent.svelte";
import { withNoteProperties, type NoteProperties } from "../campaign/notes/note-properties";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { embedWorkspace } from "../authoring/embeds/embed-workspace";
import type { NoteContext } from "../authoring/pfm/pfm";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import { flushSync, onMount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { NavigationError } from "./navigation/go-command";
import { GoNavigation, type GoView } from "./navigation/go-navigation";
import type { EditorGoState } from "./editor/note-editor";
import { firstBlockedDraft } from "../drafts/draft";
import { draftRecovery } from "../drafts/draft-recovery";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import { writeTabLayout } from "./note-tabs/tab-layout";
import { type EditStep, type NotePath } from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";
import { appUpdateControls } from "../updates/app-update-controls.svelte";
import { subscribeToWritingMenu } from "./writing-menu";

import type { EditingSession, Editor, WritingScreenProps } from "./writing-screen-types";

export type { WritingScreenProps } from "./writing-screen-types";

export function writingScreen(id: string, props: () => WritingScreenProps) {
  const state = new WritingScreenState();

  // Read reactive values when a workflow runs, including after an awaited effect.
  const host: WritingTabsHost &
    WritingNoteOpeningHost &
    WritingConflictsHost &
    WritingWorkspaceHost &
    WritingInputHost &
    WritingFocusHost &
    WritingNoteMutationsHost = {
    state,
    get tabSessions() {
      return tabSessions;
    },
    canLeave,
    canNavigate,
    get session() {
      return session;
    },
    get activeTab() {
      return activeTab;
    },
    get compact() {
      return compact;
    },
    get rail() {
      return rail;
    },
    get tabs() {
      return tabs;
    },
    get focusNote() {
      return focus.focusNote;
    },
    get openNote() {
      return noteOpening.openNote;
    },
    get overlayVisible() {
      return overlayVisible;
    },
    get showNote() {
      return noteOpening.showNote;
    },
    reconcileProperties,
    get embeds() {
      return embeds;
    },
    get workspace() {
      return workspace;
    },
    get handleSaveStatus() {
      return conflicts.handleSaveStatus;
    },
    get settleTab() {
      return noteTabs.settleTab;
    },
    get showDeferredConflict() {
      return conflicts.showDeferredConflict;
    },
    get search() {
      return search;
    },
    get goNavigation() {
      return goNavigation;
    },
    get focusActiveTab() {
      return noteTabs.focusActiveTab;
    },
    get activateNoteTab() {
      return noteTabs.activateNoteTab;
    },
    get recoverUnavailableTab() {
      return noteTabs.recoverUnavailableTab;
    },
    errorMessage,
    get recovery() {
      return recovery;
    },
    flushBeforeLeaving,
    closeRail,
    get parentChooser() {
      return parentChooser;
    },
    get noteChooserOpen() {
      return noteChooserOpen;
    },
    get changingNotes() {
      return changingNotes;
    },
    get going() {
      return going;
    },
    get editor() {
      return editor;
    },
    get actionableDraft() {
      return actionableDraft;
    },
    get parentEdits() {
      return parentEdits;
    },
    get draftToRetry() {
      return draftToRetry;
    },
    get retryBlocked() {
      return retryBlocked;
    },
    get draft() {
      return draft;
    },
    get removeDeletedNote() {
      return noteMutations.removeDeletedNote;
    },
    get discardConflictSession() {
      return noteMutations.discardConflictSession;
    },
    get snapshot() {
      return snapshot;
    },
    get reading() {
      return reading;
    },
    get finishOpen() {
      return noteOpening.finishOpen;
    },
    get restoration() {
      return restoration;
    },
    get initialTabLayout() {
      return initialTabLayout;
    },
    get changingWorkspaceBlocked() {
      return changingWorkspaceBlocked;
    },
    get reviewingDraft() {
      return reviewingDraft;
    },
    draftsToSettle,
    get choosing() {
      return choosing;
    },
    get requestExit() {
      return requestExit;
    },
    get retainedReturnText() {
      return retainedReturnText;
    },
    get hasNativeGo() {
      return !!props().subscribeToGo;
    },
    get isMac() {
      return isMac;
    },
    get closeNoteTab() {
      return noteTabs.closeNoteTab;
    },
    get dismissFormat() {
      return noteOpening.dismissFormat;
    },
    get newNote() {
      return newNote;
    },
    get noteMutationActive() {
      return noteMutationActive;
    },
    get readingDocument() {
      return readingDocument;
    },
    get focusInOverlay() {
      return focusInOverlay;
    },
    get editors() {
      return editors;
    },
    get mountSnapshot() {
      return noteOpening.mountSnapshot;
    },
    get goView() {
      return goView;
    },
  };

  const noteTabs = writingTabs(host);
  const noteOpening = writingNoteOpening(host);
  const conflicts = writingConflicts(host);
  const campaignSession = writingWorkspace(host);
  const input = writingInput(host);
  const focus = writingFocus(host);
  const noteMutations = writingNoteMutations(host);
  const workspace = $derived(props().workspace);
  const initialTabLayout = $derived(props().initialTabLayout);
  const nativeTitleBar = $derived(props().nativeTitleBar ?? false);
  const requestExit = $derived(props().requestExit);

  const railId = `${id}-notes`;
  const tabSessions = new TabSessions<EditingSession>();
  const tabs = $derived(tabSessions.tabs);
  const activeTab = $derived(tabSessions.active);
  const session = $derived(tabSessions.current);
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  const editors = new SvelteMap<EditingSession, Editor>();
  const editor = $derived(session && editors.get(session));

  const openEditors = $derived.by(() => {
    const mounted = new Map<NotePath, EditingSession>();

    for (const { path } of tabs) {
      const opened = tabSessions.find(path);

      if (opened && editors.has(opened)) mounted.set(path, opened);
    }

    return mounted;
  });

  const search = writingSearch({
    campaign: () => state.campaign,
    canOpen: (): boolean => Boolean(canNavigate() && !state.formatChoice && !editor?.isComposing()),
    canRestoreFocus: (): boolean => Boolean(!changingNotes && !reviewingDraft && !noteChooserOpen),
    documentPane: () => state.documentPane,
    mounted: () => openEditors,
    readDraft: (opened) => editors.get(opened)?.readDraftSource(),
    destination: () => (state.review ? undefined : session),
    scrollTo: focus.scrollToPassage,
    readNote: (handle, path) => workspace.readNote(handle, path),
  });

  $effect.pre(() => {
    if (
      search.open &&
      (state.opening || state.closing || reviewingDraft || newNote.open || state.formatChoice)
    ) {
      search.close();
    }
  });

  const embeds = embedWorkspace({
    workspace: () => workspace,
    findSource({ campaign: source, path }: NoteContext) {
      const opened = source.workspace === state.campaign?.workspace && tabSessions.find(path);
      const mounted = opened && editors.get(opened);

      return opened && mounted ? { editor: mounted, draft: opened.draft } : undefined;
    },
  });

  const readingDocument = $derived(session?.view.reading);

  $effect.pre(() => {
    if (state.readerJump && (session !== state.readerJump.session || !readingDocument))
      state.readerJump = undefined;
  });
  const settlingTab = $derived(!!state.settlingSession);

  const saveError = $derived.by(() => {
    const status = actionableDraft?.status;

    return status?.kind === "failed" && status.error.kind !== "conflict"
      ? errorMessage(status.error)
      : "";
  });

  const recovery = draftRecovery((current) => {
    state.review = current;
  });

  const recoveryWarning = $derived(session?.view.recoveryWarning ?? "");
  const choosing = $derived(state.review?.kind === "choosing");
  const choiceError = $derived(state.review?.kind === "ready" ? (state.review.error ?? "") : "");

  const blockedUpdate = $derived.by(() => {
    const blocked = state.updateBlockedPath && tabSessions.find(state.updateBlockedPath);

    if (blocked !== session && blocked?.view.status.kind === "failed") {
      return blocked;
    }
  });

  const rail = writingRail(railId, {
    get available() {
      return !!state.campaign && !emptyCampaign;
    },
    get toggleBlocked() {
      return newNote.open || parentEdits.loading || noteMutationActive;
    },
    focusDocument: (options) => state.documentPane.focus(options),
  });

  const parentChooser = writingRoomParent({
    activePath: () => snapshot?.path,
    documentPane: () => state.documentPane,
    canChange: () => Boolean(canNavigate() && !state.formatChoice),
    reviewing: () => !!state.review,
    startInteraction() {
      state.noteRequest += 1;
      state.blockedMessage = "";
    },
    showDeferredConflict: conflicts.showDeferredConflict,
    campaign: () => state.campaign,
    workspace: () => workspace,
    mountedRoom(path) {
      const opened = tabSessions.find(path);
      const mounted = opened && editors.get(opened);

      if (!opened || !mounted) return undefined;

      return {
        draft: opened.draft,
        change: (catalog, request) => {
          const result = mounted.changeRoomParent(catalog, request);

          if (Result.isSuccess(result) && opened.view.reading) {
            opened.view.reading = mounted.readDocument();
          }

          return result;
        },
      };
    },
    reconcile: reconcileProperties,
    openRecovered: recovery.openRecovered,
    report: (message) => (state.blockedMessage = message),
  });

  const parentEdits = parentChooser.edits;

  const actionableDraft = $derived(
    parentChooser.actionableDraft(session && { draft: session.draft, status: session.view.status }),
  );

  function reconcileProperties(path: NotePath, properties: NoteProperties) {
    state.campaign = withNoteProperties(state.campaign, path, properties);
  }

  const currentRailNote = $derived.by(() => {
    const reviewedPath = state.review?.conflict.path;

    if (reviewedPath && !parentEdits.handles(reviewedPath)) return reviewedPath;

    return state.formatChoice?.snapshot.path ?? snapshot?.path;
  });

  const emptyCampaign = $derived(state.campaign?.notes.length === 0);
  const compact = $derived(rail.compact);
  const railOpen = $derived(rail.open || !!parentChooser.room);
  const overlayVisible = $derived(Boolean(!emptyCampaign && railOpen && (compact || !rail.open)));
  const focusInOverlay = $derived(overlayVisible || search.open);

  function closeRail() {
    if (parentChooser.room) parentChooser.close();
    else rail.close();
  }

  function toggleRail() {
    if (parentChooser.room) parentChooser.close();
    else rail.toggle();
  }

  const goNavigation = new GoNavigation<EditingSession>({
    current() {
      if (!goInteractionAvailable()) return;

      const campaign = state.campaign;

      if (!session || !editor) return;

      if (!campaign) {
        return undefined;
      }

      const position = editor.goState();

      if (!position?.available) {
        return undefined;
      }

      return {
        session,
        editor,
        handle: campaign.workspace,
        workspace: {
          readNote: (handle, path) => workspace.readNote(handle, path),
          openDraft: (handle, path) =>
            embeds.afterAnchor(path, () => workspace.openDraft(handle, path)),
        },
        target: position.target,
      };
    },
    findEditor: (parked) => editors.get(parked),
    flushBeforeLeaving,
    findSession: (path) => tabSessions.find(path),
    async showLinkedNote(destination) {
      if (destination.kind === "live") {
        noteOpening.showNote(tabSessions.planOpen(destination.session.snapshot.path, "replace"));
      } else {
        await noteOpening.finishOpen({
          snapshot: destination.snapshot,
          mode: "replace",
          preserveGoReturn: true,
        });

        return;
      }

      await focus.focusNote();
    },
    showSession(next) {
      flushSync(() => {
        next.view.reading = undefined;
        noteOpening.showNote(tabSessions.planOpen(next.snapshot.path, "replace"));
      });
    },
    onStart() {
      state.noteRequest += 1;
    },
    onViewChange: showGoView,
    onOutcome(outcome) {
      state.noteError = Result.isFailure(outcome) ? errorMessage(outcome.error) : "";
    },
    onReturnSettled(typingStayed) {
      if (typingStayed) state.blockedMessage = "Return stopped. Your typing stayed in this note.";

      conflicts.showDeferredConflict();
    },
  });

  function showGoView(view: GoView<EditingSession>) {
    goView = view;
    tabSessions.keepForGo(view.parkedSessions);

    if (!view.running) {
      state.goState = editor?.goState();
      conflicts.showDeferredConflict();
    }
  }

  let goView = $state.raw<GoView<EditingSession>>(goNavigation.view());
  const going = $derived(goView.running);
  const retainedReturnText = $derived(goView.retainedText);

  const editorSessions = $derived(tabSessions.mountedSessions);

  $effect(() => {
    if (state.campaign?.key) {
      writeTabLayout(state.campaign.key, tabSessions.layout);
    }
  });

  const newNote = writingNewNote({
    campaign: () => state.campaign,
    workspace: () => workspace,
    editor: () => editor,
    documentPane: () => state.documentPane,
    canOpen: (): boolean =>
      !!state.campaign &&
      !changingNotes &&
      !noteChooserOpen &&
      !state.formatChoice &&
      !reviewingDraft &&
      !going,
    onOpen: () => {
      state.noteRequest += 1;
    },
    onDismiss: conflicts.showDeferredConflict,
    canSave: flushBeforeLeaving,
    onCreate: noteMutations.showCreatedNote,
    report: (message) => (state.blockedMessage = message),
    errorMessage,
  });

  const deletion = writingDeletion({
    campaign: () => state.campaign,
    workspace: () => workspace,
    canStart: () => !!canNavigate() && !search.open && !state.formatChoice && !retainedReturnText,
    onStart() {
      state.noteRequest += 1;
    },
    pendingSource(path) {
      const opened = tabSessions.find(path);

      if (!opened?.draft.hasPendingEdits) return;
      const source = editors.get(opened)?.readDraftSource();

      return source && { draft: opened.draft, markdownLf: source.markdownLf };
    },
    draftsToSettle,
    canSettle: (path) => canLeave(tabSessions.find(path)),
    onDelete: noteMutations.applyDeletedNote,
    onDismiss: conflicts.showDeferredConflict,
  });

  const restoration = writingRestoration({
    campaign: () => state.campaign,
    workspace: () => workspace,
    writingOrder: () => editor?.nextWritingUndo() ?? Option.none(),
    undoWriting: () => {
      if (readingDocument) reading.runHistory(false);
      else editor?.runHistory(false);
    },
    onRestore: noteMutations.applyRestoredNote,
    onDismiss: conflicts.showDeferredConflict,
  });

  const noteMutationActive = $derived(deletion.active || restoration.active);
  const changingNotes = $derived(state.opening || state.closing || settlingTab);
  const noteChooserOpen = $derived(newNote.open || parentChooser.busy || noteMutationActive);
  const reviewingDraft = $derived(!!state.review || state.closeBlocked);

  const changingWorkspaceBlocked = $derived(
    changingNotes || newNote.open || parentEdits.loading || going || noteMutationActive,
  );

  const retryBlocked = $derived(state.closing || state.closeBlocked || going);
  const draftToRetry = $derived(actionableDraft?.draft);

  function goInteractionAvailable() {
    return (
      !search.open &&
      !changingNotes &&
      !noteChooserOpen &&
      !readingDocument &&
      !state.formatChoice &&
      !overlayVisible &&
      !reviewingDraft &&
      !state.savingAgain
    );
  }

  const showGo = $derived(!going && goInteractionAvailable() && state.goState?.available);
  const isMac = /Mac/.test(navigator.platform);
  const commandModifier = isMac ? "⌘" : "Ctrl+";

  const reading = writingReading({
    isMac,
    documentPane: () => state.documentPane,
    session: () => session,
    editor: (opened) => editors.get(opened),
    canEdit: canEditNote,
    canSwitch: () => !!canNavigate() && !overlayVisible && !state.formatChoice,
    formatPending: () => !!state.formatChoice,
    report: (message) => (state.blockedMessage = message),
    focusNote: focus.focusNote,
  });

  const installTransitionBlocked = $derived(changingNotes || noteChooserOpen || going);

  const installDraftBlocked = $derived(
    state.formatChoice ||
      state.savingAgain ||
      state.review ||
      state.closeBlocked ||
      retainedReturnText,
  );

  const updates = appUpdateControls({
    getAppUpdate: () => props().appUpdate,
    isClosing: () => state.closing,
    revealInRail: revealUpdateInRail,
    closeOverlay: closeUpdateOverlay,
    beginInstallation,
    flushForInstallation,
    finishInstallation,
  });

  function revealUpdateInRail() {
    if (state.campaign && !emptyCampaign) rail.open = true;
  }

  function closeUpdateOverlay() {
    if (overlayVisible) closeRail();
  }

  function beginInstallation() {
    if (installTransitionBlocked || state.noteTransitions > 0) return false;

    const editorBusy = editor?.isCreating() || editor?.isComposing();

    if (installDraftBlocked || editorBusy) return false;

    state.closing = true;
    state.exiting = true;

    return true;
  }

  async function flushForInstallation() {
    const blocked = await firstBlockedDraft(draftsToSettle(), (draft) => draft.flush());

    if (!blocked && !state.review) return Result.succeed(undefined);

    state.updateBlockedPath = blocked?.path;

    return Result.fail({ kind: "draft-blocked" } as const);
  }

  function finishInstallation() {
    state.exiting = false;
    state.closing = false;
    conflicts.showDeferredConflict();
  }

  function appendEdit(opened: EditingSession, step: EditStep, status: "pending" | "saved") {
    state.blockedMessage = "";

    if (status === "pending") {
      opened.draft.append(step);
    }

    embeds.invalidate(opened.snapshot.path);
    search.recordEdit(opened);
    goNavigation.recordEdit(opened, step);
  }

  function canLeave(opened: EditingSession | undefined) {
    const mounted = opened && editors.get(opened);

    if (mounted?.isCreating()) {
      state.blockedMessage = "Wait for the new note to finish.";

      return false;
    }

    if (mounted?.isComposing()) {
      state.blockedMessage = "Finish composing text before leaving this note.";

      return false;
    }

    return true;
  }

  async function flushBeforeLeaving() {
    const current = session;

    return canLeave(current) && (await current?.draft.flush()) !== false && canLeave(current);
  }

  function* draftsToSettle() {
    const parent = parentEdits.pending;

    if (parent) yield parent;

    for (const { snapshot, draft } of tabSessions.openedSessions) {
      yield { path: snapshot.path, draft };
    }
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

  function canAnchorNote(opened: EditingSession) {
    const mounted = editors.get(opened);

    return (
      tabSessions.find(opened.snapshot.path) === opened &&
      !!mounted &&
      !mounted.isComposing() &&
      !mounted.isCreating() &&
      opened.view.status.kind !== "failed" &&
      writeAvailable(opened)
    );
  }

  function canEditNote(opened: EditingSession) {
    return opened === session && writeAvailable(opened);
  }

  function writeAvailable(opened: EditingSession) {
    return (
      !state.formatChoice &&
      !state.changingCampaign &&
      !state.closing &&
      !state.exiting &&
      opened !== state.settlingSession &&
      !state.review &&
      !state.closeBlocked &&
      !noteMutationActive
    );
  }

  function canNavigate() {
    const blocked =
      changingNotes || noteChooserOpen || reviewingDraft || going || state.savingAgain;

    return !!state.campaign && !blocked;
  }

  onMount(() => {
    const unwatchViewport = rail.watchViewport();
    window.addEventListener("keydown", input.handleGoKey, true);
    window.addEventListener("keydown", input.handleUndoKey, true);

    const unsubscribe = subscribeToWritingMenu(props(), {
      go(command) {
        if (command === "search-notes") search.toggle();
        else if (!search.open) void goNavigation.run(command);
      },
      openFolder: () => void campaignSession.openFolder(),
      newNote: newNote.show,
      toggleRail,
      toggleReading: input.shortcuts.toggleReading,
      close: () => void campaignSession.closeApp(),
      checkUpdate: () => void updates.check("menu"),
      edit: input.applyEditorMenuAction,
      undo: input.undoFromMenu,
    });

    void campaignSession.restore().then(() => updates.check("launch"));

    return () => {
      unwatchViewport();
      window.removeEventListener("keydown", input.handleGoKey, true);
      window.removeEventListener("keydown", input.handleUndoKey, true);
      unsubscribe();
    };
  });

  return {
    embeds,
    canAnchorNote,
    id,
    railId,
    updates,
    workspace: () => workspace,
    goNavigation,
    deletion,
    restoration,
    search,
    openSearchResult: focus.openSearchResult,
    readingJump: focus.readingJump,
    finishReadingJump: focus.finishReadingJump,
    tabSessions,
    editors,
    get nativeTitleBar() {
      return nativeTitleBar;
    },
    get compact() {
      return compact;
    },
    get campaign() {
      return state.campaign;
    },
    get emptyCampaign() {
      return emptyCampaign;
    },
    get tabs() {
      return tabs;
    },
    get commandHeld() {
      return state.commandHeld;
    },
    get currentRailNote() {
      return currentRailNote;
    },
    get railOpen() {
      return railOpen;
    },
    get activeTab() {
      return activeTab;
    },
    get focusInOverlay() {
      return focusInOverlay;
    },
    get overlayVisible() {
      return overlayVisible;
    },
    get noteError() {
      return state.noteError;
    },
    get folderError() {
      return state.folderError;
    },
    get blockedMessage() {
      return state.blockedMessage;
    },
    get retainedReturnText() {
      return retainedReturnText;
    },
    get tabFailure() {
      return state.tabFailure;
    },
    get blockedUpdate() {
      return blockedUpdate;
    },
    get opening() {
      return state.opening;
    },
    get closing() {
      return state.closing;
    },
    get settlingTab() {
      return settlingTab;
    },
    get formatChoice() {
      return state.formatChoice;
    },
    get importError() {
      return state.importError;
    },
    get session() {
      return session;
    },
    get editorSessions() {
      return editorSessions;
    },
    get recoveryWarning() {
      return recoveryWarning;
    },
    get createError() {
      return state.createError;
    },
    get saveError() {
      return saveError;
    },
    get snapshot() {
      return snapshot;
    },
    get savingAgain() {
      return state.savingAgain;
    },
    get showGo() {
      return showGo;
    },
    get goState() {
      return state.goState;
    },
    get goView() {
      return goView;
    },
    get commandModifier() {
      return commandModifier;
    },
    get review() {
      return state.review;
    },
    get choiceError() {
      return choiceError;
    },
    get choosing() {
      return choosing;
    },
    get closeBlocked() {
      return state.closeBlocked;
    },
    get exitBlockedPath() {
      return state.exitBlocked?.path;
    },
    get parentRoom() {
      return parentChooser.room;
    },
    newNote,
    set documentPane(value: HTMLElement) {
      state.documentPane = value;
    },
    set formatHeading(value: HTMLHeadingElement | undefined) {
      state.formatHeading = value;
    },
    get railToggle() {
      return rail.toggleButton;
    },
    set railToggle(value: HTMLButtonElement | undefined) {
      rail.toggleButton = value;
    },
    set commandHeld(value: boolean) {
      state.commandHeld = value;
    },
    set blockedMessage(value: string) {
      state.blockedMessage = value;
    },
    set goState(value: EditorGoState | undefined) {
      state.goState = value;
    },
    handleWindowKey: input.handleWindowKey,
    openRoomParentChooser: parentChooser.open,
    changeRoomParent: parentChooser.change,
    selectRoomParent: parentChooser.select,
    detachRoomParent: parentChooser.detach,
    canChangeRoomParent: parentChooser.canChange,
    reconcileProperties,
    closeRail,
    toggleRail,
    activateNoteTab: noteTabs.activateNoteTab,
    closeNoteTab: noteTabs.closeNoteTab,
    openNote: noteOpening.openNote,
    openFolder: campaignSession.openFolder,
    linkedNote: input.linkedNote,
    openLinkedTab: input.openLinkedTab,
    chooseFormat: noteOpening.chooseFormat,
    appendEdit,
    onCreateLinkedNote: noteMutations.onCreateLinkedNote,
    showDeferredConflict: conflicts.showDeferredConflict,
    canEditNote,
    updateReadingTask: reading.updateTask,
    retrySave: conflicts.retrySave,
    cancelRecovered: conflicts.cancelRecovered,
    chooseConflict: conflicts.chooseConflict,
    keepEditing: campaignSession.keepEditing,
    closeApp: campaignSession.closeApp,
  };
}

export type WritingScreenModel = ReturnType<typeof writingScreen>;
