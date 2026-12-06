import { roomParentChooser } from "./room-parent-chooser.svelte";
import { roomParentEdits } from "./room-parent-edits.svelte";
import { notePropertiesFromSnapshot, type NoteProperties } from "./note-properties";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { embedWorkspace } from "./embed-workspace";
import type { EmbedSource } from "./embed-content";
import type { NoteContext } from "./pfm";
import { flushSync, onMount, tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { NavigationError } from "./go-command";
import { GoNavigation, keyboardGoCommand, type GoView } from "./go-navigation";
import type { EditorGoState } from "./note-editor";
import type { EditorMenuAction } from "./editor-menu";
import { NoteDraft, type DraftStatus } from "./draft";
import { draftRecovery, type ConflictReview } from "./draft-recovery";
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
} from "./campaign-workspace";

import { writingRail } from "./writing-rail.svelte";
import { commandOnly, handleWritingShortcut } from "./writing-shortcuts";
import { appUpdateControls } from "./app-update-controls.svelte";
import { subscribeToWritingMenu, type WritingMenuSubscriptions } from "./writing-menu";
import type { mountNoteEditor } from "./note-editor";

type NoteIntent = {
  mode: OpenMode;
  preserveGoReturn?: boolean;
  preferredFormat?: NoteFormat;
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

type DraftTarget = { path: NotePath; draft: NoteDraft };

type EditingSession = {
  snapshot: Snapshot;
  format: NoteFormat;
  draft: NoteDraft;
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
  | "focusReturnPoint"
  | "insertTypedText"
  | "hasFocus"
  | "focus"
  | "runMenuAction"
  | "runHistory"
  | "toggleTask"
  | "isComposing"
  | "isCreating"
  | "anchorEmbedTarget"
  | "changeRoomParent"
> & {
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

  const embeds = embedWorkspace({
    workspace: () => workspace,
    findSource({ campaign: source, path }: NoteContext) {
      const opened = source.workspace === campaign?.workspace && tabSessions.find(path);
      const mounted = opened && editors.get(opened);

      return opened && mounted ? { editor: mounted, draft: opened.draft } : undefined;
    },
  });

  const readingDocument = $derived(session?.view.reading);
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
    const status =
      session?.view.status.kind === "failed" ? session.view.status : parentEdits.pending?.status;

    return status?.kind === "failed" && status.error.kind !== "conflict"
      ? errorMessage(status.error)
      : "";
  });

  let createError = $state("");
  let newNoteOpen = $state(false);
  let creatingNote = $state(false);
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
  let restoreNewNoteFocus: (() => void) | undefined;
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
      return newNoteOpen || parentEdits.loading;
    },
    focusDocument: (options) => documentPane.focus(options),
  });

  const parentChooser = roomParentChooser();

  const parentEdits = roomParentEdits({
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

  function reconcileProperties(path: NotePath, properties: NoteProperties) {
    if (!campaign) return;

    const entry = campaign.notes.find((note) => note.path === path);

    if (
      entry &&
      (entry.properties.type !== properties.type || entry.properties.parent !== properties.parent)
    ) {
      campaign = {
        ...campaign,
        notes: campaign.notes.map((note) => (note === entry ? { ...note, properties } : note)),
      };
    }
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

  function closeRail() {
    if (parentChooser.room) parentChooser.close();
    else rail.close();
  }

  function toggleRail() {
    if (parentChooser.room) parentChooser.close();
    else rail.toggle();
  }

  function focusRoomParent(path: NotePath) {
    if (session?.snapshot.path !== path || review) return;

    documentPane
      .querySelector<HTMLElement>(
        ".editor-session:not(.parked) :not([inert]).note-content [data-room-parent-choose], " +
          ".editor-session:not(.parked) .note-preview [data-room-parent-choose]",
      )
      ?.focus({ preventScroll: true });
  }

  function openRoomParentChooser(path: NotePath) {
    if (session?.snapshot.path !== path || !canChangeRoomParent()) return;

    noteRequest += 1;
    parentChooser.open(path, () => focusRoomParent(path));
  }

  function canChangeRoomParent() {
    return Boolean(canNavigate() && !formatChoice && !parentEdits.pending);
  }

  async function changeRoomParent(room: NotePath, parent?: NotePath) {
    if (!canChangeRoomParent()) return;

    noteRequest += 1;
    blockedMessage = "";
    await parentEdits.change({ room, parent: Option.some(parent) });
    showDeferredConflict();
  }

  function selectRoomParent(parent: NotePath) {
    const room = parentChooser.room;

    if (!room) return;

    parentChooser.close();
    void changeRoomParent(room, parent);
  }

  async function detachRoomParent(room: NotePath) {
    const changed = changeRoomParent(room);
    await tick();
    focusRoomParent(room);
    await changed;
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

  function goInteractionAvailable() {
    return (
      !opening &&
      !closing &&
      !newNoteOpen &&
      !parentChooser.room &&
      !parentEdits.loading &&
      !readingDocument &&
      !formatChoice &&
      !overlayVisible &&
      !review &&
      !closeBlocked &&
      !savingAgain &&
      !settlingTab
    );
  }

  const showGo = $derived(!going && goInteractionAvailable() && goState?.available);
  const isMac = /Mac/.test(navigator.platform);
  const commandModifier = isMac ? "⌘" : "Ctrl+";

  function setCampaign(opened: Campaign) {
    noteRequest += 1;
    campaign = opened;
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

  const installTransitionBlocked = $derived(
    opening ||
      closing ||
      newNoteOpen ||
      going ||
      settlingTab ||
      !!parentChooser.room ||
      parentEdits.loading,
  );

  const installDraftBlocked = $derived(
    formatChoice || savingAgain || review || closeBlocked || retainedReturnText,
  );

  const updates = appUpdateControls({
    getAppUpdate: () => props().appUpdate,
    isClosing: () => closing,
    revealInRail() {
      if (!campaign || emptyCampaign) return false;

      rail.open = true;

      return true;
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
      const blocked = await firstBlockedDraft((opened) => opened.draft.flush());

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

  async function firstBlockedDraft(
    settle: (target: Pick<DraftTarget, "draft">) => Promise<boolean>,
    skipped?: ReadonlySet<NotePath>,
  ): Promise<DraftTarget | undefined> {
    const parent = parentEdits.pending;

    if (parent && !skipped?.has(parent.path) && !(await settle(parent))) return parent;

    const opened = await tabSessions.firstBlockedSession((session) => {
      const handled = session.draft === parent?.draft || skipped?.has(session.snapshot.path);

      return handled ? Promise.resolve(true) : settle(session);
    });

    return opened && { path: opened.snapshot.path, draft: opened.draft };
  }

  async function saveOrRecover(opened: Pick<EditingSession, "draft">, retry = false) {
    if (retry) {
      await opened.draft.retry();
    }

    return (
      (await opened.draft.flush()) || (await opened.draft.recoverBeforeClose()) === "can-close"
    );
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

  function captureNewNoteFocus() {
    if (editor?.hasFocus()) return editor.focus;

    const focused = document.activeElement;

    const trigger =
      focused instanceof HTMLElement && focused !== document.body ? focused : documentPane;

    return () => trigger.focus({ preventScroll: true });
  }

  function showNewNote() {
    if (
      !campaign ||
      opening ||
      closing ||
      newNoteOpen ||
      parentChooser.room ||
      parentEdits.loading ||
      formatChoice ||
      review ||
      closeBlocked ||
      going ||
      settlingTab
    ) {
      return;
    }

    if (editor?.isCreating() || editor?.isComposing()) {
      blockedMessage = editor.isCreating()
        ? "Wait for the new note to finish."
        : "Finish composing text before creating a note.";

      return;
    }

    noteRequest += 1;
    restoreNewNoteFocus = captureNewNoteFocus();
    newNoteOpen = true;
  }

  function dismissNewNote() {
    newNoteOpen = false;
    restoreNewNoteFocus?.();
    restoreNewNoteFocus = undefined;
    showDeferredConflict();
  }

  async function createNote(request: NewNoteRequest): Promise<string> {
    if (!campaign || campaign.workspace !== request.workspace || creatingNote) {
      return "Prep Vibe couldn’t create the note. Try again.";
    }

    creatingNote = true;

    try {
      if (!(await flushBeforeLeaving())) {
        return "The current note couldn’t be saved. Cancel to review it before creating another note.";
      }

      const result = await workspace.createNote(request);

      if (Result.isFailure(result)) {
        return errorMessage(result.error);
      }

      campaign = {
        ...campaign,
        notes: [
          ...campaign.notes,
          { path: result.value.path, title: request.title, properties: { type: request.noteType } },
        ],
      };
      goNavigation.clearReturn();
      noteError = "";
      blockedMessage = "";

      if (compact) rail.open = false;
      mountSnapshot(result.value, "pfm", tabSessions.planOpen(result.value.path, "replace"));
      newNoteOpen = false;
      restoreNewNoteFocus = undefined;
      await tick();
      editor?.focus("end");

      return "";
    } finally {
      creatingNote = false;
    }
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
      newNoteOpen ||
      parentChooser.room ||
      parentEdits.loading ||
      opening ||
      closing ||
      going ||
      settlingTab ||
      review ||
      formatChoice ||
      goNavigation.isReturning() ||
      editor?.isComposing()
    ) {
      return;
    }

    const activeStatus = session?.view.status;

    const activeConflict =
      activeStatus?.kind === "failed" && activeStatus.error.kind === "conflict";

    recovery.trackSave(
      (activeConflict ? activeStatus : parentEdits.pending?.status) ?? { kind: "ready" },
    );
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
    const currentDraft =
      session?.view.status.kind === "failed" ? draft : parentEdits.pending?.draft;

    if (!currentDraft || savingAgain || closing || closeBlocked || going) {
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

  async function chooseConflict(choice: ConflictChoice) {
    if (!campaign || !review || closing || closeBlocked) {
      return;
    }

    const path = review.conflict.path;
    const opened = tabSessions.find(path);
    const pendingParent = parentEdits.pending?.path === path ? parentEdits.pending : undefined;

    const background = path !== session?.snapshot.path && parentEdits.handles(path);

    const conflictDraft = opened?.draft ?? pendingParent?.draft;
    const intent = recoveredIntent ?? { mode: "replace", preserveGoReturn: true };
    let resolved: Snapshot | undefined;
    let warning = "";

    const accepted = await recovery.choose(
      choice,
      {
        workspace,
        handle: campaign.workspace,
        active: conflictDraft ? { draft: conflictDraft, path } : undefined,
      },
      (resolution) => {
        warning = resolution.warning;
        blockedMessage = "";
        parentEdits.finishResolution(path);

        if (resolution.kind !== "deleted") {
          reconcileProperties(path, notePropertiesFromSnapshot(resolution.snapshot));
        }

        switch (resolution.kind) {
          case "deleted": {
            if (campaign) {
              campaign = {
                ...campaign,
                notes: campaign.notes.filter((note) => note.path !== path),
              };
            }

            const tab = tabs.find((item) => item.path === path);

            const removal = tab && tabSessions.planClose(tab.id);

            if (removal) {
              tabSessions.commit(removal);
            }

            if (opened && goView.parkedSessions.includes(opened)) {
              goNavigation.clearReturn();
            }

            tabSessions.forgetSession(path);
            break;
          }

          case "kept-live":
            if (opened) {
              opened.view.status = { kind: "ready" };
              opened.view.reading = undefined;
              opened.view.recoveryWarning = warning;
            }

            break;
          case "open":
            if (opened && goView.parkedSessions.includes(opened)) {
              goNavigation.clearReturn();
            }

            tabSessions.forgetSession(path);

            if (!background) resolved = resolution.snapshot;
            break;
        }
      },
    );

    if (accepted) {
      recoveredIntent = undefined;

      if (resolved) {
        await finishOpen({ ...intent, snapshot: resolved, warning });
      } else {
        await focusActiveTab();
      }
    }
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
    if (
      opening ||
      closing ||
      newNoteOpen ||
      parentEdits.loading ||
      choosing ||
      going ||
      settlingTab ||
      !requestExit ||
      (closeBlocked && !discard)
    ) {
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

      const blocked = await firstBlockedDraft(saveOrRecover, approvedDiscards);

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
    if (
      opening ||
      closing ||
      newNoteOpen ||
      parentEdits.loading ||
      review ||
      closeBlocked ||
      going ||
      settlingTab ||
      !canLeave(session)
    ) {
      return;
    }

    parentChooser.close(false);
    const focused = document.activeElement;
    opening = true;
    changingCampaign = true;
    noteRequest += 1;

    const blocked = await firstBlockedDraft((opened) => saveOrRecover(opened, retry));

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
      overlayVisible
    ) {
      return;
    }

    if (choice) {
      formatHeading?.focus();
    } else if (readingDocument) {
      activeReadingPreview()?.focus({ preventScroll: true });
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

  async function toggleReading() {
    if (going || closing || settlingTab || parentChooser.room || !session) {
      return;
    }

    if (editor?.isCreating()) {
      blockedMessage = "Wait for the new note to finish.";
    } else if (readingDocument) {
      session.view.reading = undefined;
      await focusNote();
    } else if (editor?.isComposing()) {
      blockedMessage = "Finish composing text before opening the preview.";
    } else {
      session.view.reading = editor?.readDocument();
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
      !closeBlocked
    );
  }

  function activeReadingPreview() {
    return documentPane?.querySelector<HTMLElement>(".editor-session:not(.parked) .note-preview");
  }

  async function updateReadingTask(opened: EditingSession, from: number) {
    const activeEditor = editors.get(opened);

    if (!opened.view.reading || !canEditNote(opened) || !activeEditor?.toggleTask(from)) {
      return;
    }

    const preview = activeReadingPreview();
    const focusTask = preview?.contains(document.activeElement);
    opened.view.reading = activeEditor.readDocument();

    if (focusTask) {
      await tick();

      if (opened === session) {
        preview
          ?.querySelector<HTMLInputElement>(`input[data-marker="${from}"]`)
          ?.focus({ preventScroll: true });
      }
    }
  }

  function handleReadingHistory(event: KeyboardEvent) {
    const modifier = isMac ? event.metaKey : event.ctrlKey;
    const opened = session;
    const preview = activeReadingPreview();

    if (
      !opened?.view.reading ||
      !canEditNote(opened) ||
      !modifier ||
      event.altKey ||
      event.key.toLowerCase() !== "z" ||
      !preview?.contains(document.activeElement)
    ) {
      return;
    }

    if (editor?.runHistory(event.shiftKey)) {
      event.preventDefault();
      opened.view.reading = editor.readDocument();

      void tick().then(() => {
        if (opened === session) {
          preview.focus({ preventScroll: true });
        }
      });
    }
  }

  function canNavigate() {
    return (
      campaign &&
      !opening &&
      !closing &&
      !newNoteOpen &&
      !parentChooser.room &&
      !parentEdits.loading &&
      !review &&
      !closeBlocked &&
      !going &&
      !settlingTab &&
      !savingAgain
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
      const safe = await saveOrRecover(opened, retrySave);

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
    mode: OpenMode,
    mount: (transition: TabTransition) => boolean,
    focus: boolean,
    retry = false,
  ) {
    const transition = tabSessions.planOpen(path, mode);

    if (mode === "append" && transition.retiring) {
      const retryOpen = () => {
        if (canNavigate()) {
          noteRequest += 1;
          void placeNote(path, mode, mount, focus, true);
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

    if (focus) {
      await focusNote();
    } else {
      showDeferredConflict();
    }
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
      mode,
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

    const intent: NoteIntent = { mode, preserveGoReturn: !!tab, preferredFormat: tab?.format };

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
      intent.mode,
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

  async function openNote(path: NotePath, mode: OpenMode = "replace", focus = true) {
    if (!campaign || !canNavigate()) return;

    if (parentEdits.pending?.path === path && !tabSessions.find(path)) {
      blockedMessage = "Retry saving the Room’s parent before opening it.";

      return;
    }

    if (!canLeave(session)) return;

    const tab = tabs.find((item) => item.path === path);

    if (tab && tabSessions.find(path)) {
      selectMountedTab(tab, mode);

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
    if (props().subscribeToGo || !editor?.goState()) {
      return;
    }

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
      if (overlayVisible && !newNoteOpen) closeRail();
    },
    showNewNote,
  };

  function handleWindowKey(event: KeyboardEvent) {
    handleReadingHistory(event);
    commandHeld = event.metaKey;

    if (parentChooser.room && event.key === "Escape") {
      event.preventDefault();
      parentChooser.close();

      return;
    }

    handleWritingShortcut(shortcuts, event);
  }

  function applyEditorMenuAction(action: EditorMenuAction) {
    if (closing || readingDocument || formatChoice || overlayVisible || review || closeBlocked)
      return;

    goNavigation.interruptReturn();
    editor?.runMenuAction(action);
  }

  onMount(() => {
    const unwatchViewport = rail.watchViewport();
    window.addEventListener("keydown", handleGoKey, true);

    const unsubscribe = subscribeToWritingMenu(props(), {
      go: (command) => void goNavigation.run(command),
      openFolder: () => void openFolder(),
      newNote: showNewNote,
      toggleRail,
      close: () => void closeApp(),
      checkUpdate: () => void updates.check("menu"),
      edit: applyEditorMenuAction,
    });

    void restore().then(() => updates.check("launch"));

    return () => {
      unwatchViewport();
      window.removeEventListener("keydown", handleGoKey, true);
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
    get creatingNote() {
      return creatingNote;
    },
    get newNoteOpen() {
      return newNoteOpen;
    },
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
    openRoomParentChooser,
    changeRoomParent,
    selectRoomParent,
    detachRoomParent,
    canChangeRoomParent,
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
    toggleReading,
    appendEdit,
    onCreateLinkedNote,
    showDeferredConflict,
    canEditNote,
    updateReadingTask,
    retrySave,
    cancelRecovered,
    chooseConflict,
    keepEditing,
    closeApp,
    createNote,
    dismissNewNote,
  };
}

export type WritingScreenModel = ReturnType<typeof writingScreen>;
