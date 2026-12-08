import { writingNewNote } from "./writing-new-note.svelte";
import { writingDeletion } from "./writing-deletion.svelte";
import { writingRestoration } from "./writing-restoration.svelte";
import { writingReading } from "./writing-reading";
import { writingRoomParent } from "./writing-room-parent.svelte";
import {
  notePropertiesFromSnapshot,
  withNoteProperties,
  type NoteProperties,
} from "./note-properties";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { embedWorkspace } from "./embed-workspace";
import type { EmbedSource } from "./embed-content";
import type { NoteContext, SourceRange } from "./pfm";
import { writingSearch } from "./writing-search.svelte";
import type { RankedExcerpt, SearchResult } from "./note-search";
import { flushSync, onMount, tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { NavigationError } from "./go-command";
import { GoNavigation, keyboardGoCommand, type GoView } from "./go-navigation";
import type { EditorGoState } from "./note-editor";
import type { EditorMenuAction } from "./editor-menu";
import { firstBlockedDraft, NoteDraft, type DraftStatus, type DraftTarget } from "./draft";
import { draftRecovery, type AcceptedResolution, type ConflictReview } from "./draft-recovery";
import { detectNoteFormat, prepareNote, type NoteFormat } from "./note-import";
import {
  TabSessions,
  type NoteTab,
  type OpenMode,
  type TabId,
  type TabTransition,
} from "./note-tabs.svelte";
import { readTabLayout, writeTabLayout, type TabLayout } from "./tab-layout";
import type { AppUpdate } from "./tauri-update";
import {
  chooseCampaign,
  restoreLastCampaign,
  selectNote,
  type Campaign,
  type CampaignWorkspace,
  type ConflictChoice,
  type TypedCreatePlan,
  type DraftChanges,
  type DraftOpen,
  type EditStep,
  type NewNoteRequest,
  type NotePath,
  type Snapshot,
  type TypedNoteEntry,
} from "./campaign-workspace";

import { writingRail } from "./writing-rail.svelte";
import { commandOnly, handleWritingShortcut, undoShortcut } from "./writing-shortcuts";
import { appUpdateControls } from "./app-update-controls.svelte";
import { subscribeToWritingMenu, type WritingMenuSubscriptions } from "./writing-menu";
import type { mountNoteEditor } from "./note-editor";
import type { DeleteReceipt } from "./note-deletion-contract";

type NoteIntent = {
  mode: OpenMode;
  preserveGoReturn?: boolean;
  preferredFormat?: NoteFormat;
  excerpt?: RankedExcerpt;
};

type NoteOpening = NoteIntent & {
  snapshot: Snapshot;
  warning?: string;
  preserveRailFocus?: boolean;
  focusOnOpen?: boolean;
};

type SessionPresentation = {
  reading: ReturnType<Editor["readDocument"]>;
  status: DraftStatus;
  recoveryWarning: string;
};

type EditingSession = {
  snapshot: Snapshot;
  format: NoteFormat;
  draft: NoteDraft;
  preparedForImport: boolean;
  importNotices: readonly string[];
  view: SessionPresentation;
};

export type WritingScreenProps = WritingMenuSubscriptions & {
  workspace: CampaignWorkspace;
  nativeTitleBar?: boolean;
  initialTabLayout?: TabLayout;
  appUpdate?: AppUpdate;
  requestExit?: (discard?: readonly Pick<DraftChanges, "workspace" | "path">[]) => Promise<void>;
};

type Editor = Pick<
  ReturnType<typeof mountNoteEditor>,
  | "scrollToPassage"
  | "focusReturnPoint"
  | "insertTypedText"
  | "hasFocus"
  | "focus"
  | "runMenuAction"
  | "runHistory"
  | "nextWritingUndo"
  | "isolateWritingGroup"
  | "toggleTask"
  | "isComposing"
  | "isCreating"
  | "anchorEmbedTarget"
  | "changeRoomParent"
  | "applyCommittedSnapshot"
> & {
  readDraftSource(): ReturnType<ReturnType<typeof mountNoteEditor>["readDraftSource"]> | undefined;
  readEmbedSource(context: NoteContext): EmbedSource | undefined;
  goState(): EditorGoState | undefined;
  readDocument(): ReturnType<ReturnType<typeof mountNoteEditor>["readDocument"]> | undefined;
  headlineObserver(): ReturnType<typeof mountNoteEditor>["watchHeadlines"] | undefined;
  captureReturnPoint():
    | ReturnType<ReturnType<typeof mountNoteEditor>["captureReturnPoint"]>
    | undefined;
  restoreReturnPoint(
    point: Parameters<ReturnType<typeof mountNoteEditor>["restoreReturnPoint"]>[0],
  ): ReturnType<ReturnType<typeof mountNoteEditor>["restoreReturnPoint"]> | undefined;
};

export function writingScreen(id: string, props: () => WritingScreenProps) {
  const workspace = $derived(props().workspace);
  const initialTabLayout = $derived(props().initialTabLayout);
  const nativeTitleBar = $derived(props().nativeTitleBar ?? false);
  const requestExit = $derived(props().requestExit);

  const railId = `${id}-notes`;

  let campaign = $state<Campaign>();
  const tabSessions = new TabSessions<EditingSession>();
  const tabs = $derived(tabSessions.tabs);
  const activeTab = $derived(tabSessions.active);
  const session = $derived(tabSessions.current);
  let commandHeld = $state(false);
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  let goState = $state.raw<EditorGoState>();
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
    campaign: () => campaign,
    canOpen: (): boolean => Boolean(canNavigate() && !formatChoice && !editor?.isComposing()),
    canRestoreFocus: (): boolean => Boolean(!changingNotes && !reviewingDraft && !noteChooserOpen),
    documentPane: () => documentPane,
    mounted: () => openEditors,
    readDraft: (opened) => editors.get(opened)?.readDraftSource(),
    destination: () => (review ? undefined : session),
    scrollTo: scrollToPassage,
    readNote: (handle, path) => workspace.readNote(handle, path),
  });

  $effect.pre(() => {
    if (search.open && (opening || closing || reviewingDraft || newNote.open || formatChoice)) {
      search.close();
    }
  });

  const embeds = embedWorkspace({
    workspace: () => workspace,
    findSource({ campaign: source, path }: NoteContext) {
      const opened = source.workspace === campaign?.workspace && tabSessions.find(path);
      const mounted = opened && editors.get(opened);

      return opened && mounted ? { editor: mounted, draft: opened.draft } : undefined;
    },
  });

  const readingDocument = $derived(session?.view.reading);
  let readerJump = $state.raw<{ session: EditingSession; range: SourceRange }>();

  $effect.pre(() => {
    if (readerJump && (session !== readerJump.session || !readingDocument)) readerJump = undefined;
  });
  let formatChoice = $state.raw<NoteOpening>();
  let recoveredIntent: NoteIntent | undefined;
  let settlingSession = $state.raw<EditingSession>();
  const settlingTab = $derived(!!settlingSession);
  let tabFailure = $state.raw<{ path: NotePath; retry: () => void }>();
  let exitBlocked = $state.raw<DraftTarget>();
  const approvedDiscards = new Set<NotePath>();
  let importError = $state("");
  let formatHeading = $state<HTMLHeadingElement>();
  let opening = $state(true);
  let folderError = $state("");
  let noteError = $state("");

  const saveError = $derived.by(() => {
    const status = actionableDraft?.status;

    return status?.kind === "failed" && status.error.kind !== "conflict"
      ? errorMessage(status.error)
      : "";
  });

  let createError = $state("");
  let savingAgain = $state(false);
  let review = $state.raw<ConflictReview>();

  const recovery = draftRecovery((current) => {
    review = current;
  });

  const recoveryWarning = $derived(session?.view.recoveryWarning ?? "");
  const choosing = $derived(review?.kind === "choosing");
  const choiceError = $derived(review?.kind === "ready" ? (review.error ?? "") : "");
  let closeBlocked = $state(false);
  let blockedMessage = $state("");
  let changingCampaign = false;
  let closing = $state(false);
  let exiting = false;
  let noteRequest = 0;
  let noteTransitions = 0;
  let documentPane: HTMLElement;
  let updateBlockedPath = $state<NotePath>();

  const blockedUpdate = $derived.by(() => {
    const blocked = updateBlockedPath && tabSessions.find(updateBlockedPath);

    if (blocked !== session && blocked?.view.status.kind === "failed") {
      return blocked;
    }
  });

  const rail = writingRail(railId, {
    get available() {
      return !!campaign && !emptyCampaign;
    },
    get toggleBlocked() {
      return newNote.open || parentEdits.loading || noteMutationActive;
    },
    focusDocument: (options) => documentPane.focus(options),
  });

  const parentChooser = writingRoomParent({
    activePath: () => snapshot?.path,
    documentPane: () => documentPane,
    canChange: () => Boolean(canNavigate() && !formatChoice),
    reviewing: () => !!review,
    startInteraction() {
      noteRequest += 1;
      blockedMessage = "";
    },
    showDeferredConflict,
    campaign: () => campaign,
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
    report: (message) => (blockedMessage = message),
  });

  const parentEdits = parentChooser.edits;

  const actionableDraft = $derived(
    parentChooser.actionableDraft(session && { draft: session.draft, status: session.view.status }),
  );

  function reconcileProperties(path: NotePath, properties: NoteProperties) {
    campaign = withNoteProperties(campaign, path, properties);
  }

  const currentRailNote = $derived.by(() => {
    const reviewedPath = review?.conflict.path;

    if (reviewedPath && !parentEdits.handles(reviewedPath)) return reviewedPath;

    return formatChoice?.snapshot.path ?? snapshot?.path;
  });

  const emptyCampaign = $derived(campaign?.notes.length === 0);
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
      if (!goInteractionAvailable() || !session || !editor || !campaign) {
        return undefined;
      }

      const state = editor.goState();

      if (!state?.available) {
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
        target: state.target,
      };
    },
    findEditor: (parked) => editors.get(parked),
    flushBeforeLeaving,
    findSession: (path) => tabSessions.find(path),
    async showLinkedNote(destination) {
      if (destination.kind === "live") {
        showNote(tabSessions.planOpen(destination.session.snapshot.path, "replace"));
      } else {
        await finishOpen({
          snapshot: destination.snapshot,
          mode: "replace",
          preserveGoReturn: true,
        });

        return;
      }

      await focusNote();
    },
    showSession(next) {
      flushSync(() => {
        next.view.reading = undefined;
        showNote(tabSessions.planOpen(next.snapshot.path, "replace"));
      });
    },
    onStart() {
      noteRequest += 1;
    },
    onViewChange: showGoView,
    onOutcome(outcome) {
      noteError = Result.isFailure(outcome) ? errorMessage(outcome.error) : "";
    },
    onReturnSettled(typingStayed) {
      if (typingStayed) blockedMessage = "Return stopped. Your typing stayed in this note.";

      showDeferredConflict();
    },
  });

  function showGoView(view: GoView<EditingSession>) {
    goView = view;
    tabSessions.keepForGo(view.parkedSessions);

    if (!view.running) {
      goState = editor?.goState();
      showDeferredConflict();
    }
  }

  let goView = $state.raw<GoView<EditingSession>>(goNavigation.view());
  const going = $derived(goView.running);
  const retainedReturnText = $derived(goView.retainedText);

  const editorSessions = $derived(tabSessions.mountedSessions);

  $effect(() => {
    if (campaign?.key) {
      writeTabLayout(campaign.key, tabSessions.layout);
    }
  });

  const newNote = writingNewNote({
    campaign: () => campaign,
    workspace: () => workspace,
    editor: () => editor,
    documentPane: () => documentPane,
    canOpen: (): boolean =>
      !!campaign &&
      !changingNotes &&
      !noteChooserOpen &&
      !formatChoice &&
      !reviewingDraft &&
      !going,
    onOpen: () => {
      noteRequest += 1;
    },
    onDismiss: showDeferredConflict,
    canSave: flushBeforeLeaving,
    onCreate: showCreatedNote,
    report: (message) => (blockedMessage = message),
    errorMessage,
  });

  const deletion = writingDeletion({
    campaign: () => campaign,
    workspace: () => workspace,
    canStart: () => !!canNavigate() && !search.open && !formatChoice && !retainedReturnText,
    onStart() {
      noteRequest += 1;
    },
    pendingSource(path) {
      const opened = tabSessions.find(path);

      if (!opened?.draft.hasPendingEdits) return;
      const source = editors.get(opened)?.readDraftSource();

      return source && { draft: opened.draft, markdownLf: source.markdownLf };
    },
    draftsToSettle,
    canSettle: (path) => canLeave(tabSessions.find(path)),
    onSource: applyRewrittenSource,
    onDelete: applyDeletedNote,
    onDismiss: showDeferredConflict,
  });

  const restoration = writingRestoration({
    campaign: () => campaign,
    workspace: () => workspace,
    writingOrder: () => editor?.nextWritingUndo() ?? Option.none(),
    undoWriting: () => {
      if (readingDocument) reading.runHistory(false);
      else editor?.runHistory(false);
    },
    draftsToSettle,
    canSettle: (path) => canLeave(tabSessions.find(path)),
    onSource: applyRewrittenSource,
    onRestore: applyRestoredNote,
    onDismiss: showDeferredConflict,
  });

  const noteMutationActive = $derived(deletion.active || restoration.active);
  const changingNotes = $derived(opening || closing || settlingTab);
  const noteChooserOpen = $derived(newNote.open || parentChooser.busy || noteMutationActive);
  const reviewingDraft = $derived(!!review || closeBlocked);

  const changingWorkspaceBlocked = $derived(
    changingNotes || newNote.open || parentEdits.loading || going || noteMutationActive,
  );

  const retryBlocked = $derived(closing || closeBlocked || going);
  const draftToRetry = $derived(actionableDraft?.draft);

  function goInteractionAvailable() {
    return (
      !search.open &&
      !changingNotes &&
      !noteChooserOpen &&
      !readingDocument &&
      !formatChoice &&
      !overlayVisible &&
      !reviewingDraft &&
      !savingAgain
    );
  }

  const showGo = $derived(!going && goInteractionAvailable() && goState?.available);
  const isMac = /Mac/.test(navigator.platform);
  const commandModifier = isMac ? "⌘" : "Ctrl+";

  const reading = writingReading({
    isMac,
    documentPane: () => documentPane,
    session: () => session,
    editor: (opened) => editors.get(opened),
    canEdit: canEditNote,
    canSwitch: () => !!canNavigate() && !overlayVisible && !formatChoice,
    formatPending: () => !!formatChoice,
    report: (message) => (blockedMessage = message),
    focusNote,
  });

  function setCampaign(opened: Campaign) {
    search.close();
    noteRequest += 1;
    campaign = opened;
    deletion.reset();
    restoration.reset();
    const startingTabs = initialTabLayout ?? (opened.key ? readTabLayout(opened.key) : undefined);
    tabSessions.reset(startingTabs, opened.notes);
    updateBlockedPath = undefined;
    goNavigation.clearReturn();
    tabFailure = undefined;
    recoveredIntent = undefined;
    formatChoice = undefined;
    importError = "";
    createError = "";
    noteError = "";
    blockedMessage = "";
    parentChooser.close(false);
    parentEdits.reset();
    rail.reset();
  }

  async function restore() {
    const outcome = await restoreLastCampaign(workspace);

    if (Result.isFailure(outcome)) {
      folderError = errorMessage(outcome.error);
    } else if (Option.isSome(outcome.value)) {
      setCampaign(outcome.value.value);
    }

    opening = false;

    if (activeTab) {
      await focusActiveTab(initialTabLayout === undefined);
    }
  }

  const installTransitionBlocked = $derived(changingNotes || noteChooserOpen || going);

  const installDraftBlocked = $derived(
    formatChoice || savingAgain || review || closeBlocked || retainedReturnText,
  );

  const updates = appUpdateControls({
    getAppUpdate: () => props().appUpdate,
    isClosing: () => closing,
    revealInRail() {
      if (campaign && !emptyCampaign) rail.open = true;
    },
    closeOverlay() {
      if (overlayVisible) closeRail();
    },
    beginInstallation() {
      if (installTransitionBlocked || noteTransitions > 0) return false;

      if (installDraftBlocked || editor?.isCreating() || editor?.isComposing()) return false;

      closing = true;
      exiting = true;

      return true;
    },
    async flushForInstallation() {
      const blocked = await firstBlockedDraft(draftsToSettle(), (draft) => draft.flush());

      if (!blocked && !review) return true;

      updateBlockedPath = blocked?.path;

      return false;
    },
    finishInstallation() {
      exiting = false;
      closing = false;
      showDeferredConflict();
    },
  });

  function appendEdit(opened: EditingSession, step: EditStep, status: "pending" | "saved") {
    blockedMessage = "";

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
      blockedMessage = "Wait for the new note to finish.";

      return false;
    }

    if (mounted?.isComposing()) {
      blockedMessage = "Finish composing text before leaving this note.";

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

  function showCreatedNote(created: Snapshot, request: NewNoteRequest) {
    if (!campaign) return;

    campaign = {
      ...campaign,
      notes: [
        ...campaign.notes,
        { path: created.path, title: request.title, properties: { type: request.noteType } },
      ],
    };
    goNavigation.clearReturn();
    noteError = "";
    blockedMessage = "";

    if (compact) rail.open = false;

    mountSnapshot(created, "pfm", tabSessions.planOpen(created.path, "replace"));
  }

  async function onCreateLinkedNote(plan: TypedCreatePlan) {
    if (!session || !campaign || opening || closing || review || closeBlocked) {
      return;
    }

    const opened = session;
    createError = "";
    const result = await opened.draft.createAndLink(plan);

    if (Result.isFailure(result)) {
      if (result.error.kind !== "conflict") {
        createError = errorMessage(result.error);
      }

      return;
    }

    campaign = {
      ...campaign,
      notes: [
        ...campaign.notes,
        { path: result.value.path, title: plan.title, properties: { type: plan.noteType } },
      ],
    };
    blockedMessage = "";
    opened.view.recoveryWarning = "";

    return { plan, context: { campaign, path: opened.snapshot.path } };
  }

  function showDeferredConflict() {
    if (
      noteChooserOpen ||
      changingNotes ||
      going ||
      review ||
      formatChoice ||
      goNavigation.isReturning() ||
      editor?.isComposing()
    ) {
      return;
    }

    recovery.trackSave(actionableDraft?.status ?? { kind: "ready" });
    recovery.revealDeferred();
  }

  function handleSaveStatus(path: NotePath, opened: EditingSession, status: DraftStatus) {
    parentEdits.trackStatus(path, status);

    if (tabSessions.find(path) !== opened) {
      return;
    }

    opened.view.status = status;

    if (status.kind === "saved") {
      opened.view.recoveryWarning = status.recoveryWarning ?? "";
    }

    if (opened === session) {
      showDeferredConflict();
    }
  }

  async function retrySave() {
    const currentDraft = draftToRetry;

    if (!currentDraft || savingAgain || retryBlocked) {
      return;
    }

    const trigger = document.activeElement;
    savingAgain = true;
    await tick();
    editor?.focus();

    try {
      await currentDraft.retry();
      await tick();

      if (
        !review &&
        !closeBlocked &&
        draft === currentDraft &&
        (document.activeElement === document.body || document.activeElement === trigger)
      ) {
        editor?.focus();
      }
    } finally {
      savingAgain = false;
      showDeferredConflict();
    }
  }

  function discardConflictSession(path: NotePath, opened?: EditingSession) {
    if (opened && goView.parkedSessions.includes(opened)) goNavigation.clearReturn();

    tabSessions.forgetSession(path);
  }

  function removeDeletedNote(path: NotePath) {
    if (!campaign) return;

    campaign = { ...campaign, notes: campaign.notes.filter((note) => note.path !== path) };
    const tab = tabs.find((item) => item.path === path);
    const removal = tab && tabSessions.planClose(tab.id);

    if (removal) tabSessions.commit(removal);
  }

  function applyRewrittenSource(committed: Snapshot) {
    reconcileProperties(committed.path, notePropertiesFromSnapshot(committed));
    const opened = tabSessions.find(committed.path);

    if (!opened) return;

    const prepared = prepareNote(committed, opened.format);
    const snapshot = Result.isSuccess(prepared) ? prepared.value.snapshot : committed;
    const preparation = Result.isSuccess(prepared) ? prepared.value.preparation : undefined;
    opened.draft.accept(committed.revision, preparation);
    opened.snapshot = snapshot;
    opened.preparedForImport = !!preparation;

    const mounted = editors.get(opened);
    const step = mounted?.applyCommittedSnapshot(snapshot);

    if (step) appendEdit(opened, step, "saved");

    if (opened.view.reading) opened.view.reading = mounted?.readDocument();
  }

  function applyDeletedNote(
    receipt: DeleteReceipt,
    note: TypedNoteEntry,
    sources: readonly Snapshot[],
  ) {
    const path = receipt.target;
    restoration.record(receipt, note.title);

    for (const source of sources) applyRewrittenSource(source);

    for (const mounted of editors.values()) mounted.isolateWritingGroup();

    discardConflictSession(path, tabSessions.find(path));
    approvedDiscards.delete(path);
    removeDeletedNote(path);
    embeds.refresh();

    if (compact) rail.open = false;
    else if (!activeTab) rail.open = true;
    void focusActiveTab();
  }

  function applyRestoredNote(target: Snapshot, sources: readonly Snapshot[], title: string) {
    if (!campaign) return;

    const { path } = target;
    campaign = {
      ...campaign,
      notes: [...campaign.notes, { path, title, properties: notePropertiesFromSnapshot(target) }],
    };

    for (const source of sources) applyRewrittenSource(source);
    embeds.refresh();
  }

  function applyAcceptedConflict(
    path: NotePath,
    opened: EditingSession | undefined,
    resolution: AcceptedResolution,
  ) {
    blockedMessage = "";
    const parentChange = parentEdits.handles(path);
    parentEdits.finishResolution(path);

    if (resolution.kind === "deleted") {
      removeDeletedNote(path);
      discardConflictSession(path, opened);

      return;
    }

    reconcileProperties(path, notePropertiesFromSnapshot(resolution.snapshot));

    if (resolution.kind === "open") {
      discardConflictSession(path, opened);

      return;
    }

    if (opened) {
      opened.view.status = { kind: "ready" };
      opened.view.recoveryWarning = resolution.warning;

      if (!parentChange) opened.view.reading = undefined;
    }
  }

  async function chooseConflict(choice: ConflictChoice) {
    if (!campaign || !review || closing || closeBlocked) return;

    const path = review.conflict.path;
    const opened = tabSessions.find(path);
    const parentChange = parentEdits.handles(path);
    const background = parentChange && path !== snapshot?.path;
    const preview = parentChange && !background ? reading.position() : undefined;
    const conflictDraft = opened?.draft ?? parentEdits.draftFor(path);
    const intent = recoveredIntent ?? { mode: "replace", preserveGoReturn: true };
    const preferredFormat = parentChange ? opened?.format : intent.preferredFormat;
    let resolved: Extract<AcceptedResolution, { kind: "open" }> | undefined;

    const accepted = await recovery.choose(
      choice,
      {
        workspace,
        handle: campaign.workspace,
        active: conflictDraft ? { draft: conflictDraft, path } : undefined,
      },
      (resolution) => {
        applyAcceptedConflict(path, opened, resolution);

        if (resolution.kind === "open" && !background) resolved = resolution;
      },
    );

    if (!accepted) return;

    recoveredIntent = undefined;

    if (!resolved) {
      await focusActiveTab();

      return;
    }

    await finishOpen({
      ...intent,
      snapshot: resolved.snapshot,
      warning: resolved.warning,
      preferredFormat,
      focusOnOpen: !preview,
    });

    if (preview) await reading.restore(path, preview);
  }

  function cancelRecovered() {
    if (parentEdits.recoveredPath) parentEdits.finishResolution(parentEdits.recoveredPath);
    recovery.dismissRecovered();
    recoveredIntent = undefined;
    void focusNote();
  }

  function keepEditing() {
    approvedDiscards.clear();
    closeBlocked = false;
    const blockedTab = tabs.find((tab) => tab.path === exitBlocked?.path);

    if (blockedTab) {
      activateNoteTab(blockedTab.id);
    } else {
      void focusNote();
    }
  }

  async function closeApp(discard = false) {
    if (changingWorkspaceBlocked || choosing || !requestExit || (closeBlocked && !discard)) {
      return;
    }

    if (retainedReturnText) {
      blockedMessage = "Copy or dismiss the retained typing before closing.";

      return;
    }

    if (!discard && !canLeave(session)) {
      return;
    }

    parentChooser.close(false);
    closing = true;
    exiting = true;
    noteRequest += 1;

    try {
      if (discard && exitBlocked) approvedDiscards.add(exitBlocked.path);

      const blocked = await firstBlockedDraft(
        draftsToSettle(),
        (draft) => draft.saveOrRecover(),
        approvedDiscards,
      );

      if (blocked) {
        exitBlocked = blocked;
        closeBlocked = true;

        return;
      }

      const handle = campaign?.workspace;

      if (approvedDiscards.size && handle) {
        await requestExit(Array.from(approvedDiscards, (path) => ({ workspace: handle, path })));
      } else {
        await requestExit();
      }
    } finally {
      exiting = false;
      closing = false;
    }
  }

  async function openFolder(retry = false) {
    if (changingWorkspaceBlocked || reviewingDraft || !canLeave(session)) {
      return;
    }

    parentChooser.close(false);
    const focused = document.activeElement;
    opening = true;
    changingCampaign = true;
    noteRequest += 1;

    const blocked = await firstBlockedDraft(draftsToSettle(), (draft) =>
      draft.saveOrRecover(retry),
    );

    if (blocked) {
      tabFailure = { path: blocked.path, retry: () => void openFolder(true) };
      opening = false;
      changingCampaign = false;

      if (overlayVisible) {
        closeRail();
      }

      return;
    }

    tabFailure = undefined;
    const outcome = await chooseCampaign(workspace);
    changingCampaign = false;
    opening = false;

    if (Result.isFailure(outcome)) {
      folderError = errorMessage(outcome.error);

      if (overlayVisible) {
        closeRail();
        showDeferredConflict();

        return;
      }
    } else if (Option.isSome(outcome.value)) {
      folderError = "";
      setCampaign(outcome.value.value);
      await focusActiveTab();

      return;
    }

    await tick();

    showDeferredConflict();

    if (!review && focused instanceof HTMLElement && focused.isConnected) {
      focused.focus({ preventScroll: true });
    }
  }

  function showNote(transition: TabTransition, opened?: EditingSession) {
    if (!tabSessions.commit(transition, opened)) {
      return false;
    }

    if (opened)
      reconcileProperties(opened.snapshot.path, notePropertiesFromSnapshot(opened.snapshot));
    embeds.refresh();
    formatChoice = undefined;
    importError = "";
    noteError = "";
    blockedMessage = "";
    createError = "";
    tabFailure = undefined;

    return true;
  }

  function mountSnapshot(
    opened: Snapshot,
    format: NoteFormat,
    transition: TabTransition,
    warning = "",
  ) {
    if (!campaign) {
      return false;
    }

    const prepared = prepareNote(opened, format);

    if (Result.isFailure(prepared)) {
      importError = prepared.error;

      return false;
    }

    const view = $state<SessionPresentation>({
      reading: undefined,
      status: { kind: "ready" },
      recoveryWarning: warning,
    });

    const mounted: EditingSession = {
      snapshot: prepared.value.snapshot,
      format,
      draft: new NoteDraft(
        workspace,
        campaign.workspace,
        opened.path,
        opened.revision,
        (status) => handleSaveStatus(opened.path, mounted, status),
        prepared.value.preparation,
      ),
      preparedForImport: !!prepared.value.preparation,
      importNotices: prepared.value.notices,
      view,
    };

    return showNote(transition, mounted);
  }

  async function focusNote() {
    const active = activeTab;
    const choice = formatChoice;
    await tick();

    if (
      active !== activeTab ||
      choice !== formatChoice ||
      opening ||
      closing ||
      review ||
      focusInOverlay
    ) {
      return;
    }

    if (choice) {
      formatHeading?.focus();
    } else if (readingDocument) {
      reading.focus();
    } else if (editor) {
      editor.focus();
    } else {
      documentPane.focus({ preventScroll: true });
    }

    showDeferredConflict();
  }

  async function focusActiveTab(focus = true) {
    if (activeTab && !session && !formatChoice) {
      await openNote(activeTab.path, "replace", focus);
    } else if (focus) {
      await focusNote();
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
      !formatChoice &&
      !changingCampaign &&
      !closing &&
      !exiting &&
      opened !== settlingSession &&
      !review &&
      !closeBlocked &&
      !noteMutationActive
    );
  }

  function canNavigate() {
    return (
      campaign && !changingNotes && !noteChooserOpen && !reviewingDraft && !going && !savingAgain
    );
  }

  function activateNoteTab(tab: TabId) {
    const opened = tabs.find((item) => item.id === tab);

    if (!opened || !canNavigate() || !canLeave(session)) {
      return;
    }

    if (!tabSessions.find(opened.path)) {
      if (formatChoice?.snapshot.path === opened.path) {
        void focusNote();
      } else {
        void openNote(opened.path);
      }

      return;
    }

    noteRequest += 1;
    tabFailure = undefined;

    if (overlayVisible) {
      rail.open = false;
    }

    showNote(tabSessions.planOpen(opened.path, "replace"));
    void focusNote();
  }

  async function settleTab(tab: NoteTab, retry: () => void, retrySave: boolean) {
    const opened = tabSessions.find(tab.path);

    if (!canLeave(opened)) {
      return false;
    }

    if (!opened) {
      return true;
    }

    settlingSession = opened;

    try {
      const safe = await opened.draft.saveOrRecover(retrySave);

      if (!safe) {
        tabFailure = { path: tab.path, retry };
      }

      return safe;
    } finally {
      settlingSession = undefined;
    }
  }

  async function closeNoteTab(id: TabId, retry = false) {
    const transition = tabSessions.planClose(id);

    if (!transition || !canNavigate() || !canLeave(session)) {
      return;
    }

    noteRequest += 1;
    tabFailure = undefined;
    const wasActive = activeTab?.id === id;

    if (!(await settleTab(transition.retiring, () => void closeNoteTab(id, true), retry))) {
      return;
    }

    if (tabSessions.commit(transition)) {
      if (wasActive) {
        formatChoice = undefined;

        if (!activeTab && !compact) {
          rail.open = true;
        }
      }

      await focusActiveTab();
    }
  }

  async function placeNote(
    path: NotePath,
    intent: NoteIntent,
    mount: (transition: TabTransition) => boolean,
    focus: boolean,
    retry = false,
  ) {
    const transition = tabSessions.planOpen(path, intent.mode);

    if (intent.mode === "append" && transition.retiring) {
      const retryOpen = () => {
        if (canNavigate()) {
          noteRequest += 1;
          void placeNote(path, intent, mount, focus, true);
        }
      };

      if (!(await settleTab(transition.retiring, retryOpen, retry))) {
        formatChoice = undefined;

        return;
      }
    }

    if (!canLeave(session) || !mount(transition)) {
      return;
    }

    if (!focus) {
      showDeferredConflict();

      return;
    }

    await focusNote();

    search.jumpTo(intent.excerpt);
  }

  function scrollToPassage(opened: EditingSession, range: SourceRange) {
    const mounted = editors.get(opened);

    if (opened.view.reading) {
      opened.view.reading = mounted?.readDocument();
      readerJump = { session: opened, range };
    } else {
      mounted?.scrollToPassage(range.fromUtf16);
    }
  }

  function readingJump(opened: EditingSession) {
    if (readerJump?.session === opened) return readerJump.range.fromUtf16;
  }

  function finishReadingJump(opened: EditingSession) {
    if (readerJump?.session === opened) readerJump = undefined;
  }

  async function openSearchResult(result: SearchResult) {
    if (!search.open) return;

    const handle = campaign?.workspace;
    await search.dismiss();

    if (handle !== campaign?.workspace || search.open) return;

    await openNote(
      result.note.path,
      "append",
      true,
      result.kind === "text" ? result.excerpts[0] : undefined,
    );
  }

  async function finishOpen(pending: NoteOpening, format?: NoteFormat) {
    const {
      snapshot: opened,
      mode,
      warning,
      preserveRailFocus,
      focusOnOpen = true,
      preserveGoReturn,
      preferredFormat,
    } = pending;

    const chosen =
      format ?? (detectNoteFormat(opened.markdownLf) === "marked-pfm" ? "pfm" : preferredFormat);

    if (!chosen) {
      formatChoice = pending;
      importError = "";

      if (focusOnOpen) {
        await focusNote();
      }

      return;
    }

    await placeNote(
      opened.path,
      pending,
      (transition) => {
        if (!mountSnapshot(opened, chosen, transition, warning)) {
          return false;
        }

        if (mode === "replace" && !preserveGoReturn) {
          goNavigation.clearReturn();
        }

        return true;
      },
      !!format || (focusOnOpen && !preserveRailFocus),
    );
  }

  async function chooseFormat(format: NoteFormat) {
    if (!formatChoice || !canNavigate()) {
      return;
    }

    noteRequest += 1;
    await finishOpen(formatChoice, format);
  }

  function dismissFormat() {
    if (activeTab && !session && activeTab.path === formatChoice?.snapshot.path) {
      const removal = tabSessions.planClose(activeTab.id);

      if (removal) {
        tabSessions.commit(removal);
      }
    }

    formatChoice = undefined;
    void focusActiveTab();
  }

  function selectMountedTab(tab: NoteTab, mode: OpenMode) {
    const reselecting = mode === "replace" && tab.id === activeTab?.id;
    const obscured = Boolean(overlayVisible || formatChoice);

    if (reselecting && !obscured) {
      noteRequest += 1;
      noteError = "";
    } else {
      activateNoteTab(tab.id);
    }
  }

  type Selection = {
    request: number;
    path: NotePath;
    mode: OpenMode;
    focus: boolean;
    tab?: NoteTab;
    wasOverlay: boolean;
    excerpt?: RankedExcerpt;
  };

  function isCurrentSelection(selection: Selection) {
    return selection.request === noteRequest && Boolean(canNavigate());
  }

  async function recoverUnavailableTab(tab: NoteTab, focus: boolean) {
    const removal = tabSessions.planClose(tab.id);

    if (removal && tabSessions.commit(removal)) {
      await focusActiveTab(focus);
    }
  }

  async function showSelectionError(error: NavigationError, selection: Selection) {
    if (selection.tab && error.kind === "note-unavailable") {
      await recoverUnavailableTab(selection.tab, selection.focus);

      return;
    }

    noteError = errorMessage(error);

    if (selection.wasOverlay) {
      rail.open = false;
      await focusNote();
    }
  }

  function selectionCanOpen(saved: boolean, selection: Selection) {
    if (saved && isCurrentSelection(selection)) return true;

    if (selection.wasOverlay && selection.request === noteRequest) closeRail();

    return false;
  }

  async function showSelectedDraft(opened: DraftOpen | undefined, selection: Selection) {
    const { mode, path, tab, wasOverlay, focus } = selection;

    if (wasOverlay) rail.open = false;

    noteError = "";
    blockedMessage = "";

    const intent: NoteIntent = {
      mode,
      preserveGoReturn: !!tab,
      preferredFormat: tab?.format,
      excerpt: selection.excerpt,
    };

    if (opened?.kind === "needs-review") {
      formatChoice = undefined;
      recoveredIntent = intent;
      recovery.openRecovered(opened.conflict);
    } else if (opened) {
      await finishOpen({
        ...intent,
        snapshot: opened.snapshot,
        preserveRailFocus: mode === "replace" && !wasOverlay && !tab,
        focusOnOpen: focus,
      });
    } else {
      await showSelectedSession(path, intent);
    }
  }

  async function showSelectedSession(path: NotePath, intent: NoteIntent) {
    await placeNote(
      path,
      intent,
      (transition) => {
        if (!showNote(transition)) return false;

        if (intent.mode === "replace" && !intent.preserveGoReturn) goNavigation.clearReturn();

        return true;
      },
      true,
    );
  }

  async function loadSelection(currentCampaign: Campaign, selection: Selection) {
    const opened = tabSessions.find(selection.path)
      ? undefined
      : await embeds.afterAnchor(selection.path, () =>
          selectNote(workspace, currentCampaign, selection.path),
        );

    if (!isCurrentSelection(selection) || !canLeave(session)) return;

    if (opened && Result.isFailure(opened)) {
      await showSelectionError(opened.error, selection);

      return;
    }

    const replacesUntabbedNote = selection.mode === "replace" && !selection.tab;

    if (replacesUntabbedNote) {
      const saved = await flushBeforeLeaving();

      if (!selectionCanOpen(saved, selection)) return;
    }

    await showSelectedDraft(opened?.value, selection);
  }

  async function openNote(
    path: NotePath,
    mode: OpenMode = "replace",
    focus = true,
    excerpt?: RankedExcerpt,
  ) {
    if (!campaign || !canNavigate()) return;

    const mounted = tabSessions.find(path);

    if (!parentChooser.canOpenNote(path, !!mounted)) return;

    if (!canLeave(session)) return;

    const tab = tabs.find((item) => item.path === path);

    const tabToActivate = excerpt ? undefined : tab;

    if (tabToActivate && mounted) {
      selectMountedTab(tabToActivate, mode);

      return;
    }

    tabFailure = undefined;
    noteTransitions += 1;

    const selection = {
      request: ++noteRequest,
      path,
      mode,
      focus,
      tab,
      wasOverlay: overlayVisible,
      excerpt,
    };

    try {
      await loadSelection(campaign, selection);
    } finally {
      noteTransitions -= 1;
    }
  }

  function linkedNote(event: MouseEvent) {
    if (
      !commandOnly(event) ||
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      !canNavigate() ||
      !canLeave(session)
    ) {
      return;
    }

    const link = event.target.closest("[data-note-path]");

    const path = campaign?.notes.find(
      (note) => note.path === link?.getAttribute("data-note-path"),
    )?.path;

    if (path) {
      event.preventDefault();
      event.stopPropagation();
    }

    return path;
  }

  function openLinkedTab(event: MouseEvent) {
    const path = linkedNote(event);

    if (path) {
      void openNote(path, "append");
    }
  }

  function handleGoKey(event: KeyboardEvent) {
    if (props().subscribeToGo) return;

    if (search.toggleFromKey(event, isMac)) return;

    if (search.open || !editor?.goState()) return;

    const command = keyboardGoCommand(event, isMac);

    if (!command) {
      return;
    }

    if (!event.repeat) {
      void goNavigation.run(command);
    }

    event.preventDefault();
    event.stopPropagation();
  }

  const shortcuts = {
    isMac,
    get canCreateNote() {
      return Boolean(campaign);
    },
    get tabs() {
      return tabs;
    },
    get activeTab() {
      return activeTab?.id;
    },
    activateTab: activateNoteTab,
    closeTab: (tab: TabId) => void closeNoteTab(tab),
    dismissFormat() {
      if (formatChoice && !overlayVisible && canNavigate()) dismissFormat();
    },
    closeOverlay() {
      if (overlayVisible && !newNote.open) closeRail();
    },
    showNewNote: newNote.show,
    toggleReading: () => {
      if (!search.open) void reading.toggle();
    },
  };

  function handleWindowKey(event: KeyboardEvent) {
    commandHeld = event.metaKey;

    if (search.open || noteMutationActive) return;

    reading.handleHistory(event);

    if (parentChooser.room && event.key === "Escape") {
      event.preventDefault();
      parentChooser.close();

      return;
    }

    handleWritingShortcut(shortcuts, event);
  }

  function textControlOwnsUndo() {
    const focus = document.activeElement;

    if (focus instanceof HTMLTextAreaElement) return true;

    if (focus instanceof HTMLInputElement) {
      return ["text", "search", "url", "tel", "email", "password", "number"].includes(focus.type);
    }

    return focus instanceof HTMLElement && focus.isContentEditable && !focus.matches(".cm-content");
  }

  function requestUndo() {
    if (!canNavigate()) return;

    if (search.open || formatChoice) return;

    if (editor?.isComposing() || editor?.isCreating()) return;

    restoration.requestUndo();
  }

  function handleUndoKey(event: KeyboardEvent) {
    if (!campaign || !undoShortcut(event, isMac)) return;

    if (event.isComposing || textControlOwnsUndo()) return;

    event.preventDefault();
    event.stopPropagation();
    requestUndo();
  }

  function undoFromMenu() {
    if (textControlOwnsUndo()) document.execCommand("undo");
    else requestUndo();
  }

  function applyEditorMenuAction(action: EditorMenuAction) {
    if (
      closing ||
      readingDocument ||
      formatChoice ||
      overlayVisible ||
      reviewingDraft ||
      noteMutationActive
    )
      return;

    goNavigation.interruptReturn();
    editor?.runMenuAction(action);
  }

  onMount(() => {
    const unwatchViewport = rail.watchViewport();
    window.addEventListener("keydown", handleGoKey, true);
    window.addEventListener("keydown", handleUndoKey, true);

    const unsubscribe = subscribeToWritingMenu(props(), {
      go(command) {
        if (command === "search-notes") search.toggle();
        else if (!search.open) void goNavigation.run(command);
      },
      openFolder: () => void openFolder(),
      newNote: newNote.show,
      toggleRail,
      toggleReading: shortcuts.toggleReading,
      close: () => void closeApp(),
      checkUpdate: () => void updates.check("menu"),
      edit: applyEditorMenuAction,
      undo: undoFromMenu,
    });

    void restore().then(() => updates.check("launch"));

    return () => {
      unwatchViewport();
      window.removeEventListener("keydown", handleGoKey, true);
      window.removeEventListener("keydown", handleUndoKey, true);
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
    openSearchResult,
    readingJump,
    finishReadingJump,
    tabSessions,
    editors,
    get nativeTitleBar() {
      return nativeTitleBar;
    },
    get compact() {
      return compact;
    },
    get campaign() {
      return campaign;
    },
    get emptyCampaign() {
      return emptyCampaign;
    },
    get tabs() {
      return tabs;
    },
    get commandHeld() {
      return commandHeld;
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
      return noteError;
    },
    get folderError() {
      return folderError;
    },
    get blockedMessage() {
      return blockedMessage;
    },
    get retainedReturnText() {
      return retainedReturnText;
    },
    get tabFailure() {
      return tabFailure;
    },
    get blockedUpdate() {
      return blockedUpdate;
    },
    get opening() {
      return opening;
    },
    get closing() {
      return closing;
    },
    get settlingTab() {
      return settlingTab;
    },
    get formatChoice() {
      return formatChoice;
    },
    get importError() {
      return importError;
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
      return createError;
    },
    get saveError() {
      return saveError;
    },
    get snapshot() {
      return snapshot;
    },
    get savingAgain() {
      return savingAgain;
    },
    get showGo() {
      return showGo;
    },
    get goState() {
      return goState;
    },
    get goView() {
      return goView;
    },
    get commandModifier() {
      return commandModifier;
    },
    get review() {
      return review;
    },
    get choiceError() {
      return choiceError;
    },
    get choosing() {
      return choosing;
    },
    get closeBlocked() {
      return closeBlocked;
    },
    get exitBlockedPath() {
      return exitBlocked?.path;
    },
    get parentRoom() {
      return parentChooser.room;
    },
    newNote,
    set documentPane(value: HTMLElement) {
      documentPane = value;
    },
    set formatHeading(value: HTMLHeadingElement | undefined) {
      formatHeading = value;
    },
    get railToggle() {
      return rail.toggleButton;
    },
    set railToggle(value: HTMLButtonElement | undefined) {
      rail.toggleButton = value;
    },
    set commandHeld(value: boolean) {
      commandHeld = value;
    },
    set blockedMessage(value: string) {
      blockedMessage = value;
    },
    set goState(value: EditorGoState | undefined) {
      goState = value;
    },
    handleWindowKey,
    openRoomParentChooser: parentChooser.open,
    changeRoomParent: parentChooser.change,
    selectRoomParent: parentChooser.select,
    detachRoomParent: parentChooser.detach,
    canChangeRoomParent: parentChooser.canChange,
    reconcileProperties,
    closeRail,
    toggleRail,
    activateNoteTab,
    closeNoteTab,
    openNote,
    openFolder,
    linkedNote,
    openLinkedTab,
    chooseFormat,
    appendEdit,
    onCreateLinkedNote,
    showDeferredConflict,
    canEditNote,
    updateReadingTask: reading.updateTask,
    retrySave,
    cancelRecovered,
    chooseConflict,
    keepEditing,
    closeApp,
  };
}

export type WritingScreenModel = ReturnType<typeof writingScreen>;
