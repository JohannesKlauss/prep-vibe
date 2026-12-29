import { writingTabs, type WritingTabsHost } from "./writing-tabs";
import { writingNoteOpening, type WritingNoteOpeningHost } from "./writing-note-opening.svelte";
import { writingSaveStatus, type WritingSaveStatusHost } from "./writing-save-status";
import { writingWorkspace, type WritingWorkspaceHost } from "./writing-workspace";
import { writingInput, type WritingInputHost } from "./writing-input";
import { writingCommandPalette } from "./command-palette/writing-command-palette.svelte";
import { rollDiceCommand } from "./dice/roll-dice-command";
import { writingDice } from "./dice/writing-dice.svelte";
import { writingFocus, type WritingFocusHost } from "./writing-focus";
import { writingNoteMutations, type WritingNoteMutationsHost } from "./writing-note-mutations";
import { writingRename } from "./writing-rename.svelte";
import { WritingScreenState } from "./writing-screen-state.svelte";
import { writingNewNote } from "../campaign/creation/writing-new-note.svelte";
import { writingDeletion } from "../campaign/deletion/writing-deletion.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { writingReading } from "./reader/writing-reading";
import { writingNoteParent } from "../campaign/note-parents/writing-note-parent.svelte";
import { buildNoteHierarchy } from "../campaign/note-parents/note-hierarchy";
import { withNoteProperties, type NoteProperties } from "../campaign/notes/note-properties";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { embedWorkspace } from "../authoring/embeds/embed-workspace";
import type { NoteContext } from "../authoring/pfm/pfm";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import { writingConnections } from "./navigation/writing-connections.svelte";
import { flushSync, onMount, tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { NavigationError } from "./navigation/go-command";
import { GoNavigation, type GoView } from "./navigation/go-navigation";
import type { EditorGoState } from "./editor/note-editor";
import { firstBlockedDraft } from "../drafts/draft";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import { writeTabLayout } from "./note-tabs/tab-layout";
import { noteTabPath } from "./note-tabs/tab-transitions";
import { writingPdfTabs } from "./writing-pdf-tabs";
import { type EditStep, type NoteMove, type NotePath } from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";
import { appUpdateControls } from "../updates/app-update-controls.svelte";
import { subscribeToWritingMenu } from "./writing-menu";

import type { EditingSession, Editor, WritingScreenProps } from "./writing-screen-types";

export type { WritingScreenProps } from "./writing-screen-types";

export function writingScreen(id: string, props: () => WritingScreenProps, openExport: () => void) {
  const state = new WritingScreenState();
  const dice = writingDice(Math.random);
  const noteHierarchy = $derived(buildNoteHierarchy(state.campaign?.notes ?? []));

  // Read reactive values when a workflow runs, including after an awaited effect.
  const host: WritingTabsHost &
    WritingNoteOpeningHost &
    WritingSaveStatusHost &
    WritingWorkspaceHost &
    WritingInputHost &
    WritingFocusHost &
    WritingNoteMutationsHost = {
    state,
    onCampaignChange: dice.reset,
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
    get focusSource() {
      return focus.focusSource;
    },
    get openEmbedSource() {
      return noteOpening.openEmbedSource;
    },
    canEditNote,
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
      return saveStatus.handleSaveStatus;
    },
    get settleTab() {
      return noteTabs.settleTab;
    },
    get search() {
      return search;
    },
    get palette() {
      return palette;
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
    flushBeforeLeaving,
    closeRail,
    get parentChooser() {
      return parentChooser;
    },
    get editor() {
      return editor;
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
    get reading() {
      return reading;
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
  const saveStatus = writingSaveStatus(host);
  const campaignSession = writingWorkspace(host);
  const input = writingInput(host);
  const focus = writingFocus(host);
  const noteMutations = writingNoteMutations(host);
  let renameInteractionBlocked = () => false;

  function setRenameInteractionBlocked(blocked: () => boolean) {
    renameInteractionBlocked = blocked;
  }

  const workspace = $derived(props().workspace);
  const initialTabLayout = $derived(props().initialTabLayout);
  const nativeTitleBar = $derived(props().nativeTitleBar ?? false);
  const requestExit = $derived(props().requestExit);

  const railId = `${id}-notes`;
  const tabSessions = new TabSessions<EditingSession>();

  const pdfTabs = writingPdfTabs({
    state,
    tabs: tabSessions,
    focusAfterRemoval: noteTabs.focusAfterPdfRemoval,
  });

  const tabs = $derived(tabSessions.tabs);
  const activeTab = $derived(tabSessions.active);
  const session = $derived(tabSessions.current);
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  const editors = new SvelteMap<EditingSession, Editor>();
  const editor = $derived(session && editors.get(session));

  const openEditors = $derived.by(() => {
    const mounted = new Map<NotePath, EditingSession>();

    for (const tab of tabs) {
      const path = noteTabPath(tab);

      if (!path) continue;

      const opened = tabSessions.find(path);

      if (opened && editors.has(opened)) mounted.set(path, opened);
    }

    return mounted;
  });

  const search = writingSearch({
    campaign: () => state.campaign,
    canOpen: canOpenSearch,
    prepareOpen() {
      if (!overlayVisible) return;

      rail.close();

      return rail.toggleButton;
    },
    canRestoreFocus: canRestoreSearchFocus,
    documentPane: () => state.documentPane,
    mounted: () => openEditors,
    readDraft: (opened) => editors.get(opened)?.readDraftSource(),
    destination: () => session,
    scrollTo: focus.scrollToPassage,
    readNote: (handle, path) => workspace.readNote(handle, path),
  });

  const connections = writingConnections({
    campaign: () => state.campaign,
    activePath: () => snapshot?.path,
    mounted: () => openEditors,
    readDraft: (opened) => editors.get(opened)?.readDraftSource()?.document,
    sourceGeneration: () => search.generation,
    readNote: (handle, path) => workspace.readNote(handle, path),
  });

  const embeds = embedWorkspace({
    workspace: () => workspace,
    openSource: (target) => noteOpening.openEmbedSource(target),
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

    return status?.kind === "failed" ? errorMessage(status.error) : "";
  });

  const tabWarnings = $derived.by(() => {
    const failure = state.tabFailure;

    const warnings = tabs.flatMap((tab) => {
      const path = noteTabPath(tab);

      return path && path !== failure?.path && tabSessions.find(path)?.view.settlementFailed
        ? [{ path, retry: undefined }]
        : [];
    });

    return failure ? [failure, ...warnings] : warnings;
  });

  const recoveryWarning = $derived(session?.view.recoveryWarning ?? "");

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
      return (
        newNote.open || parentEdits.loading || noteMutationActive || renameInteractionBlocked()
      );
    },
    focusDocument: (options) => state.documentPane.focus(options),
  });

  const parentChooser = writingNoteParent({
    activePath: () => snapshot?.path,
    documentPane: () => state.documentPane,
    canChange: () => Boolean(canNavigate()),
    startInteraction() {
      state.noteRequest += 1;
      state.blockedMessage = "";
    },
    campaign: () => state.campaign,
    workspace: () => workspace,
    mountedNote(path) {
      const opened = tabSessions.find(path);
      const mounted = opened && editors.get(opened);

      if (!opened || !mounted) return undefined;

      return {
        change: (catalog, request) => {
          const result = mounted.changeNoteParent(catalog, request);

          if (Result.isSuccess(result) && opened.view.reading) {
            opened.view.reading = mounted.readDocument();
          }

          return result;
        },
      };
    },
    reconcile: reconcileProperties,
    report: (message) => (state.blockedMessage = message),
  });

  const parentEdits = parentChooser.edits;

  const actionableDraft = $derived(
    parentChooser.actionableDraft(session && { draft: session.draft, status: session.view.status }),
  );

  function reconcileProperties(path: NotePath, properties: NoteProperties) {
    state.campaign = withNoteProperties(state.campaign, path, properties);
  }

  function reconcileEditorProperties(opened: EditingSession, properties: NoteProperties) {
    const { path } = opened.snapshot;
    const current = noteHierarchy.noteAt(path);

    if (current && current.properties.parent !== properties.parent) {
      parentEdits.trackMounted({ path, draft: opened.draft, status: opened.view.status });
    }

    reconcileProperties(path, properties);
  }

  const currentRailNote = $derived(snapshot?.path);

  const emptyCampaign = $derived(
    state.campaign?.notes.length === 0 && state.campaign.pdfs.length === 0,
  );

  const compact = $derived(rail.compact);
  const railOpen = $derived(rail.open || !!parentChooser.choosingFor);
  const overlayVisible = $derived(Boolean(!emptyCampaign && railOpen && (compact || !rail.open)));

  function closeRail() {
    if (parentChooser.choosingFor) parentChooser.close();
    else rail.close();
  }

  function toggleRail() {
    if (parentChooser.choosingFor) parentChooser.close();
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
        noteOpening.showNote(
          tabSessions.planOpenNote(destination.session.snapshot.path, "replace"),
        );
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
        noteOpening.showNote(tabSessions.planOpenNote(next.snapshot.path, "replace"));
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
    },
  });

  function showGoView(view: GoView<EditingSession>) {
    goView = view;
    tabSessions.keepForGo(view.parkedSessions);

    if (!view.running) {
      state.goState = editor?.goState();
    }
  }

  let goView = $state.raw<GoView<EditingSession>>(goNavigation.view());
  const going = $derived(goView.running);
  const retainedReturnText = $derived(goView.retainedText);

  const editorSessions = $derived(tabSessions.mountedSessions);

  function saveTabLayout(move?: NoteMove) {
    const key = state.campaign?.key;

    return !key || writeTabLayout(key, tabSessions.layout, move);
  }

  $effect(() => {
    saveTabLayout(rename.pendingMove);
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
      !reviewingDraft &&
      !going &&
      !palette.view &&
      !renameInteractionBlocked(),
    onOpen: () => {
      state.noteRequest += 1;
    },
    canSave: flushBeforeLeaving,
    onCreate: noteMutations.showCreatedNote,
    report: (message) => (state.blockedMessage = message),
    errorMessage,
  });

  function exportPdf() {
    if (canOpenPalette() && !palette.view) openExport();
  }

  const overlayFocus = {
    captureFocus() {
      const element = document.activeElement;

      return element instanceof HTMLElement && element !== document.body ? element : undefined;
    },
    restoreFocus(origin: HTMLElement | undefined) {
      const target =
        origin?.isConnected && !origin.closest("[inert], [hidden]") ? origin : state.documentPane;

      target.focus({ preventScroll: true });
    },
  };

  const palette = writingCommandPalette(
    [
      { id: "new-note", label: "New Note", kind: "action", run: newNote.show },
      {
        id: "export-pdf",
        label: "Export PDF",
        kind: "action",
        available: () => !!snapshot,
        run: exportPdf,
      },
      rollDiceCommand(dice.start),
    ],
    {
      workspace: () => state.campaign?.workspace,
      transition: () => state.noteRequest,
      canOpen: canOpenPalette,
      ...overlayFocus,
      afterClose: tick,
    },
  );

  const focusInOverlay = $derived(overlayVisible || search.open || !!palette.view);

  const deletion = writingDeletion({
    campaign: () => state.campaign,
    workspace: () => workspace,
    canStart: () => !!canNavigate() && !search.open && !palette.view && !retainedReturnText,
    onStart() {
      state.noteRequest += 1;
    },
    draftSource: noteMutations.draftSource,
    draftsToSettle,
    canSettle: (path) => canLeave(tabSessions.find(path)),
    onDelete: noteMutations.applyDeletedNote,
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
  });

  const rename = writingRename({
    campaign: () => state.campaign,
    workspace: () => workspace,
    canStart: canStartNoteRename,
    onStart() {
      state.noteRequest += 1;
    },
    draftsToSettle,
    canSettle: (path) => canLeave(tabSessions.find(path)),
    saveLayout: saveTabLayout,
    applyReceipt(request, receipt) {
      noteMutations.applyRenamedNote(request, receipt);
      search.text.refresh(request.workspace);
    },
    errorMessage,
  });

  const noteMutationActive = $derived(deletion.active || restoration.active || rename.active);
  const changingNotes = $derived(state.opening || state.closing || settlingTab);
  const noteChooserOpen = $derived(newNote.open || parentChooser.busy || noteMutationActive);
  const reviewingDraft = $derived(state.closeBlocked);

  const changingWorkspaceBlocked = $derived(
    changingNotes ||
      newNote.open ||
      parentEdits.loading ||
      going ||
      noteMutationActive ||
      renameInteractionBlocked(),
  );

  const retryBlocked = $derived(
    state.savingAgain || state.closing || state.closeBlocked || going || rename.active,
  );

  const draftToRetry = $derived.by(() => {
    const status = actionableDraft?.status;

    return status?.kind === "failed" && status.error.kind !== "conflict"
      ? actionableDraft?.draft
      : undefined;
  });

  function goInteractionAvailable() {
    return (
      !focusInOverlay &&
      !changingNotes &&
      !noteChooserOpen &&
      !renameInteractionBlocked() &&
      !readingDocument &&
      !reviewingDraft &&
      !state.savingAgain
    );
  }

  const showGo = $derived(
    !!session && !going && goInteractionAvailable() && state.goState?.available,
  );

  const isMac = /Mac/.test(navigator.platform);
  const commandModifier = isMac ? "⌘" : "Ctrl+";

  const reading = writingReading({
    isMac,
    documentPane: () => state.documentPane,
    session: () => session,
    editor: (opened) => editors.get(opened),
    canEdit: canEditNote,
    canSwitch: () => !!canNavigate() && !overlayVisible,
    report: (message) => (state.blockedMessage = message),
    focusNote: focus.focusNote,
  });

  const installTransitionBlocked = $derived(
    changingNotes || noteChooserOpen || going || renameInteractionBlocked(),
  );

  const installDraftBlocked = $derived(
    state.savingAgain || state.closeBlocked || retainedReturnText,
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

    if (!blocked) return Result.succeed(undefined);

    state.updateBlockedPath = blocked.path;

    return Result.fail({ kind: "draft-blocked" } as const);
  }

  function finishInstallation() {
    state.exiting = false;
    state.closing = false;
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
    const status = opened.view.status;
    const conflicting = status.kind === "failed" && status.error.kind === "conflict";

    return opened === session && !conflicting && writeAvailable(opened);
  }

  function writeAvailable(opened: EditingSession) {
    return (
      !state.changingCampaign &&
      !state.closing &&
      !state.exiting &&
      opened !== state.settlingSession &&
      !state.closeBlocked &&
      !noteMutationActive
    );
  }

  function navigationBlocked() {
    return changingNotes || noteChooserOpen || reviewingDraft || going || state.savingAgain;
  }

  function canNavigate() {
    return !!state.campaign && !navigationBlocked() && !renameInteractionBlocked();
  }

  function canOpenWritingOverlay(): boolean {
    return canNavigate() && !state.exiting && !editor?.isComposing();
  }

  function canOpenSearch(): boolean {
    return canOpenWritingOverlay() && !palette.view;
  }

  function canRestoreSearchFocus(): boolean {
    return canOpenSearch() && !overlayVisible;
  }

  function canOpenPalette(): boolean {
    return canOpenWritingOverlay() && !overlayVisible && !search.open;
  }

  function canStartNoteRename() {
    return (
      !!state.campaign &&
      !navigationBlocked() &&
      !search.open &&
      !palette.view &&
      !retainedReturnText
    );
  }

  $effect.pre(() => {
    if (search.open && !canRestoreSearchFocus()) search.close();

    if (palette.view && !canOpenPalette()) palette.invalidate();
  });

  onMount(() => {
    const unwatchViewport = rail.watchViewport();
    window.addEventListener("keydown", input.handleGoKey, true);
    window.addEventListener("keydown", input.handleUndoKey, true);

    const unsubscribe = subscribeToWritingMenu(props(), {
      go: input.runGo,
      openFolder: () => void campaignSession.openFolder(),
      newNote: newNote.show,
      exportPdf,
      toggleRail,
      toggleReading: input.shortcuts.toggleReading,
      close: () => void campaignSession.closeApp(),
      checkUpdate: () => void updates.check("menu"),
      edit: input.applyEditorMenuAction,
      undo: input.undoFromMenu,
      redo: input.redoFromMenu,
    });

    void campaignSession.restore().then(() => updates.check("launch"));

    return () => {
      palette.invalidate();
      dice.reset();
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
    renameNote: rename.renameNote,
    canStartNoteRename,
    setRenameInteractionBlocked,
    get renameUnconfirmed() {
      return rename.unconfirmed;
    },
    search,
    connections,
    palette,
    overlayFocus,
    dice,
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
    get pdfPosition() {
      return tabSessions.pdfPosition;
    },
    setPdfPosition: tabSessions.setPdfPosition.bind(tabSessions),
    get isChangingCampaign() {
      return state.opening || state.closing || state.changingCampaign;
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
    get sourceNotice() {
      return session?.view.sourceNotice;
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
    get tabWarnings() {
      return tabWarnings;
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
    get session() {
      return session;
    },
    get editorSessions() {
      return editorSessions;
    },
    cleanupWarnings: state.cleanupWarnings,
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
    get closeBlocked() {
      return state.closeBlocked;
    },
    get exitBlockedPath() {
      return state.exitBlocked?.path;
    },
    get choosingParentFor() {
      return parentChooser.choosingFor;
    },
    get noteHierarchy() {
      return noteHierarchy;
    },
    newNote,
    set documentPane(value: HTMLElement) {
      state.documentPane = value;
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
    openNoteParentChooser: parentChooser.open,
    changeNoteParent: parentChooser.change,
    selectNoteParent: parentChooser.select,
    detachNoteParent: parentChooser.detach,
    canChangeNoteParent: parentChooser.canChange,
    parentHistoryBlock: parentEdits.parentHistoryBlock,
    reconcileEditorProperties,
    closeRail,
    toggleRail,
    activateNoteTab: noteTabs.activateNoteTab,
    closeNoteTab: noteTabs.closeNoteTab,
    openPdf: noteTabs.openPdf,
    pdfOpenIsCurrent: noteTabs.pdfOpenIsCurrent,
    applyPdfChange: pdfTabs.applyPdfChange,
    refreshPdfs: pdfTabs.refreshPdfs,
    openNote: noteOpening.openNote,
    openFolder: campaignSession.openFolder,
    linkedNote: input.linkedNote,
    openLinkedTab: input.openLinkedTab,
    appendEdit,
    onCreateLinkedNote: noteMutations.onCreateLinkedNote,
    canEditNote,
    updateReadingTask: reading.updateTask,
    get canRetrySave() {
      return !!draftToRetry;
    },
    retrySave: saveStatus.retrySave,
    keepEditing: campaignSession.keepEditing,
    closeApp: campaignSession.closeApp,
  };
}

export type WritingScreenModel = ReturnType<typeof writingScreen>;
