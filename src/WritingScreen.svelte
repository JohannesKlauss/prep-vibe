<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Option } from "byenull";
  import { flushSync, onMount, tick } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import type { GoCommand, NavigationError } from "./go-command";
  import { GoNavigation, keyboardGoCommand, type GoView } from "./go-navigation";
  import type { EditorGoState } from "./note-editor";
  import DraftDialogs from "./DraftDialogs.svelte";
  import NewNoteSheet from "./NewNoteSheet.svelte";
  import NoteEditor from "./NoteEditor.svelte";
  import NoteReader from "./NoteReader.svelte";
  import type { EditorMenuAction } from "./editor-menu";
  import { NoteDraft, type DraftStatus } from "./draft";
  import { draftRecovery, type ConflictReview } from "./draft-recovery";
  import { detectNoteFormat, prepareNote, type NoteFormat } from "./note-import";
  import NoteTabs from "./NoteTabs.svelte";
  import {
    TabSessions,
    type NoteTab,
    type OpenMode,
    type TabId,
    type TabTransition,
  } from "./note-tabs.svelte";
  import { readTabLayout, writeTabLayout, type TabLayout } from "./tab-layout";
  import NotesRail from "./NotesRail.svelte";
  import UpdateControls, { type UpdateFeedback, type UpdateStage } from "./UpdateControls.svelte";
  import type { AppUpdate, UpdateOffer } from "./tauri-update";
  import {
    chooseCampaign,
    restoreLastCampaign,
    selectNote,
    type Campaign,
    type CampaignWorkspace,
    type ConflictChoice,
    type CreatePlan,
    type DraftChanges,
    type EditStep,
    type NewNoteRequest,
    type NotePath,
    type Snapshot,
  } from "./campaign-workspace";

  type Subscribe = (openFolder: () => void) => Promise<() => void>;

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
    reading: ReturnType<NoteEditor["readDocument"]>;
    status: DraftStatus;
    recoveryWarning: string;
  };

  type EditingSession = {
    snapshot: Snapshot;
    format: NoteFormat;
    draft: NoteDraft;
    importNotices: readonly string[];
    view: SessionPresentation;
  };

  type Props = {
    workspace: CampaignWorkspace;
    nativeTitleBar?: boolean;
    initialTabLayout?: TabLayout;
    appUpdate?: AppUpdate;
    subscribeToCheckUpdate?: Subscribe;
    subscribeToOpenFolder?: Subscribe;
    subscribeToNewNote?: Subscribe;
    subscribeToToggleRail?: Subscribe;
    subscribeToClose?: Subscribe;
    subscribeToGo?: (run: (command: GoCommand) => void) => Promise<() => void>;
    subscribeToEditorMenu?: (run: (action: EditorMenuAction) => void) => Promise<() => void>;
    requestExit?: (discard?: readonly Pick<DraftChanges, "workspace" | "path">[]) => Promise<void>;
  };

  let {
    workspace,
    nativeTitleBar = false,
    initialTabLayout,
    appUpdate,
    subscribeToCheckUpdate,
    subscribeToOpenFolder,
    subscribeToNewNote,
    subscribeToToggleRail,
    subscribeToClose,
    subscribeToEditorMenu,
    subscribeToGo,
    requestExit,
  }: Props = $props();

  const id = $props.id();
  const railId = `${id}-notes`;
  const viewport = window.matchMedia("(width < 840px)");

  let compact = $state(viewport.matches);
  let railOpen = $state(!viewport.matches);
  let campaign = $state<Campaign>();
  const tabSessions = new TabSessions<EditingSession>();
  const tabs = $derived(tabSessions.tabs);
  const activeTab = $derived(tabSessions.active);
  const session = $derived(tabSessions.current);
  let commandHeld = $state(false);
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  let goState = $state.raw<EditorGoState>();
  const editors = new SvelteMap<EditingSession, NoteEditor>();
  const editor = $derived(session && editors.get(session));

  const readingDocument = $derived(session?.view.reading);
  let formatChoice = $state.raw<NoteOpening>();
  let recoveredIntent: NoteIntent | undefined;
  let settlingSession = $state.raw<EditingSession>();
  const settlingTab = $derived(!!settlingSession);
  let tabFailure = $state.raw<{ path: NotePath; retry: () => void }>();
  let exitBlockedSession = $state.raw<EditingSession>();
  const approvedDiscards = new Set<EditingSession>();
  let importError = $state("");
  let formatHeading = $state<HTMLHeadingElement>();
  let opening = $state(true);
  let folderError = $state("");
  let noteError = $state("");

  const saveError = $derived.by(() => {
    const status = session?.view.status;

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
  let newNoteTrigger: HTMLElement | undefined;
  let railToggle = $state<HTMLButtonElement>();
  let documentPane: HTMLElement;
  let updateOffer = $state<UpdateOffer>();
  let updateStage = $state<UpdateStage>("available");
  let updateFeedback = $state<UpdateFeedback>();
  let updateOpen = $state(false);
  let checkFeedback = $state<UpdateFeedback>();
  let updateBlockedPath = $state<NotePath>();

  const blockedUpdate = $derived.by(() => {
    const blocked = updateBlockedPath && tabSessions.find(updateBlockedPath);

    if (blocked !== session && blocked?.view.status.kind === "failed") {
      return blocked;
    }
  });

  let updateCheck: ReturnType<AppUpdate["check"]> | undefined;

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
        workspace,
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
    report(event) {
      switch (event.kind) {
        case "started":
          noteRequest += 1;
          break;
        case "changed":
          goView = event.view;
          tabSessions.keepForGo(event.view.parkedSessions);

          if (!event.view.running) {
            goState = editor?.goState();
            showDeferredConflict();
          }

          break;
        case "outcome":
          noteError = Result.isFailure(event.outcome) ? errorMessage(event.outcome.error) : "";
          break;
        case "return-settled":
          if (event.typingStayed) {
            blockedMessage = "Return stopped. Your typing stayed in this note.";
          }

          showDeferredConflict();
          break;
      }
    },
  });

  let goView = $state.raw<GoView<EditingSession>>(goNavigation.view());
  const going = $derived(goView.running);
  const retainedReturnText = $derived(goView.retainedText);

  const editorSessions = $derived(tabSessions.mountedSessions);

  $effect(() => {
    if (campaign?.key) {
      writeTabLayout(campaign.key, tabSessions.layout);
    }
  });

  const emptyCampaign = $derived(campaign?.notes.length === 0);
  const overlayVisible = $derived(!emptyCampaign && compact && railOpen);

  function goInteractionAvailable() {
    return (
      !opening &&
      !closing &&
      !newNoteOpen &&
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
    railOpen = !compact;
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

  async function checkForUpdate(source: "launch" | "menu") {
    if (!appUpdate || closing) {
      return;
    }

    if (updateStage === "downloading" && updateOffer) {
      if (source === "menu") {
        revealUpdate();
      }

      return;
    }

    const pending = (updateCheck ??= appUpdate.check());
    const result = await pending;

    if (updateCheck === pending) {
      updateCheck = undefined;
    }

    if (Result.isFailure(result)) {
      if (source === "menu") {
        showUpdateCheckStatus({
          message: "Couldn’t check for updates. Check your connection and try again.",
          action: "check",
        });
      }

      return;
    }

    if (result.value.kind === "available") {
      if (updateOffer?.id !== result.value.offer.id) {
        updateOffer = result.value.offer;
        updateStage = "available";
        updateFeedback = undefined;
      }

      if (source === "menu") {
        revealUpdate();
      }
    } else if (result.value.kind === "current") {
      updateOpen = false;
      updateOffer = undefined;

      if (source === "menu") {
        showUpdateCheckStatus({ message: `Prep Vibe ${result.value.version} is up to date.` });
      }
    }
  }

  function showUpdateCheckStatus(feedback: UpdateFeedback) {
    if (overlayVisible) {
      closeRail();
    }

    checkFeedback = feedback;
  }

  function revealUpdate() {
    checkFeedback = undefined;

    if (campaign && !emptyCampaign) {
      railOpen = true;
    } else {
      updateOpen = true;
    }
  }

  async function activateUpdate() {
    if (!appUpdate || !updateOffer || closing || updateCheck) {
      return;
    }

    checkFeedback = undefined;
    updateOpen = true;

    if (updateStage !== "available") {
      return;
    }

    updateFeedback = undefined;
    updateStage = "downloading";
    const downloaded = await appUpdate.download(updateOffer.id);

    if (Result.isSuccess(downloaded)) {
      updateStage = "ready";
    } else {
      updateStage = "available";
      updateFeedback =
        downloaded.error.kind === "stale-offer"
          ? {
              message: "This update offer expired. Check for the current version.",
              action: "check",
            }
          : {
              message:
                downloaded.error.kind === "verification-failed"
                  ? "Couldn’t verify this update. Try downloading it again."
                  : "Couldn’t download the update. Check your connection and try again.",
              action: "download",
            };
    }
  }

  async function installAfterFlush(offer: UpdateOffer) {
    if (!appUpdate || updateStage !== "ready" || offer.id !== updateOffer?.id || updateCheck) {
      return;
    }

    if (
      opening ||
      closing ||
      newNoteOpen ||
      going ||
      noteTransitions > 0 ||
      settlingTab ||
      formatChoice ||
      savingAgain ||
      review ||
      closeBlocked ||
      retainedReturnText ||
      editor?.isCreating() ||
      editor?.isComposing()
    ) {
      updateFeedback = { message: "Finish the current editor action, then try installing again." };

      return;
    }

    closing = true;
    exiting = true;
    updateStage = "installing";
    updateFeedback = undefined;

    try {
      const blocked = await tabSessions.firstBlockedSession((opened) => opened.draft.flush());

      if (blocked || review) {
        updateBlockedPath = blocked?.snapshot.path;
        updateOpen = false;

        if (overlayVisible) {
          closeRail();
        }

        return;
      }

      const installed = await appUpdate.install(offer.id);

      if (Result.isSuccess(installed)) {
        updateStage = "restarting";

        return;
      }

      if (installed.error.kind === "stale-offer") {
        updateStage = "available";
        updateFeedback = {
          message: "This update offer expired. Check for the current version.",
          action: "check",
        };

        return;
      }

      const recoveryPath =
        installed.error.kind === "previous-app-retained"
          ? ` The previous app is at ${installed.error.path}.`
          : "";

      updateFeedback = {
        message: `Couldn’t replace Prep Vibe.${recoveryPath} Download the DMG from Prep Vibe’s GitHub Releases to install it manually.`,
      };
    } finally {
      if (updateStage !== "restarting") {
        if (updateStage === "installing") {
          updateStage = "ready";
        }

        exiting = false;
        closing = false;
        showDeferredConflict();
      }
    }
  }

  function appendEdit(opened: EditingSession, step: EditStep, status: "pending" | "saved") {
    blockedMessage = "";

    if (status === "pending") {
      opened.draft.append(step);
    }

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

  async function saveOrRecover(opened: EditingSession, retry = false) {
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

  function showNewNote() {
    if (
      !campaign ||
      opening ||
      closing ||
      newNoteOpen ||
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
    const focused = document.activeElement;

    newNoteTrigger =
      focused instanceof HTMLElement && focused !== document.body ? focused : documentPane;
    newNoteOpen = true;
  }

  function dismissNewNote() {
    newNoteOpen = false;
    newNoteTrigger?.focus({ preventScroll: true });
    newNoteTrigger = undefined;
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
        notes: [...campaign.notes, { path: result.value.path, title: request.title }],
      };
      goNavigation.clearReturn();
      noteError = "";
      blockedMessage = "";
      railOpen = compact ? false : railOpen;
      mountSnapshot(result.value, "pfm", tabSessions.planOpen(result.value.path, "replace"));
      newNoteOpen = false;
      newNoteTrigger = undefined;
      await tick();
      editor?.focus("end");

      return "";
    } finally {
      creatingNote = false;
    }
  }

  async function onCreateGeneralNote(plan: CreatePlan) {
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
      notes: [...campaign.notes, { path: result.value.path, title: plan.title }],
    };
    blockedMessage = "";
    opened.view.recoveryWarning = "";

    return { plan, context: { campaign, path: opened.snapshot.path } };
  }

  function showDeferredConflict() {
    if (
      newNoteOpen ||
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

    recovery.trackSave(session?.view.status ?? { kind: "ready" });
    recovery.revealDeferred();
  }

  function handleSaveStatus(path: NotePath, opened: EditingSession, status: DraftStatus) {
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
    if (!draft || savingAgain || closing || closeBlocked || going) {
      return;
    }

    const currentDraft = draft;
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
    }
  }

  async function chooseConflict(choice: ConflictChoice) {
    if (!campaign || !review || closing || closeBlocked) {
      return;
    }

    const path = review.conflict.path;
    const opened = tabSessions.find(path);
    const intent = recoveredIntent ?? { mode: "replace", preserveGoReturn: true };
    let resolved: Snapshot | undefined;
    let warning = "";

    const accepted = await recovery.choose(
      choice,
      {
        workspace,
        handle: campaign.workspace,
        active: opened ? { draft: opened.draft, path } : undefined,
      },
      (resolution) => {
        warning = resolution.warning;
        blockedMessage = "";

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
            resolved = resolution.snapshot;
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
    recovery.dismissRecovered();
    recoveredIntent = undefined;
    void focusNote();
  }

  function keepEditing() {
    approvedDiscards.clear();
    closeBlocked = false;
    const blockedTab = tabs.find((tab) => tab.path === exitBlockedSession?.snapshot.path);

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

    closing = true;
    exiting = true;
    noteRequest += 1;

    try {
      if (discard && exitBlockedSession) {
        approvedDiscards.add(exitBlockedSession);
      }

      const blocked = await tabSessions.firstBlockedSession(saveOrRecover, approvedDiscards);

      if (blocked) {
        exitBlockedSession = blocked;
        closeBlocked = true;

        return;
      }

      const handle = campaign?.workspace;

      if (approvedDiscards.size && handle) {
        await requestExit(
          Array.from(approvedDiscards, (opened) => ({
            workspace: handle,
            path: opened.snapshot.path,
          })),
        );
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
      review ||
      closeBlocked ||
      going ||
      settlingTab ||
      !canLeave(session)
    ) {
      return;
    }

    const focused = document.activeElement;
    opening = true;
    changingCampaign = true;
    noteRequest += 1;

    const blocked = await tabSessions.firstBlockedSession((opened) => saveOrRecover(opened, retry));

    if (blocked) {
      tabFailure = { path: blocked.snapshot.path, retry: () => void openFolder(true) };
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
    if (going || closing || settlingTab || !session) {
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

  function canEditNote(opened: EditingSession) {
    return (
      opened === session &&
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
      railOpen = false;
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
          railOpen = true;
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

  async function openNote(path: NotePath, mode: OpenMode = "replace", focus = true) {
    if (!campaign || !canNavigate() || !canLeave(session)) {
      return;
    }

    const tab = tabs.find((item) => item.path === path);

    if (tab && tabSessions.find(path)) {
      if (mode === "replace" && tab.id === activeTab?.id && !overlayVisible && !formatChoice) {
        noteRequest += 1;
        noteError = "";
      } else {
        activateNoteTab(tab.id);
      }

      return;
    }

    tabFailure = undefined;
    noteTransitions += 1;
    const request = ++noteRequest;
    const currentCampaign = campaign;
    const wasOverlay = overlayVisible;

    try {
      const opened = tabSessions.find(path)
        ? undefined
        : await selectNote(workspace, currentCampaign, path);

      if (request !== noteRequest || !canNavigate() || !canLeave(session)) {
        return;
      }

      if (opened && Result.isFailure(opened)) {
        if (tab && opened.error.kind === "note-unavailable") {
          const removal = tabSessions.planClose(tab.id);

          if (removal && tabSessions.commit(removal)) {
            await focusActiveTab(focus);
          }

          return;
        }

        noteError = errorMessage(opened.error);

        if (wasOverlay) {
          railOpen = false;
          await focusNote();
        }

        return;
      }

      if (mode === "replace" && !tab) {
        const saved = await flushBeforeLeaving();

        if (!saved || request !== noteRequest || !canNavigate()) {
          if (wasOverlay && request === noteRequest) {
            closeRail();
          }

          return;
        }
      }

      if (wasOverlay) {
        railOpen = false;
      }

      noteError = "";
      blockedMessage = "";

      const intent: NoteIntent = { mode, preserveGoReturn: !!tab, preferredFormat: tab?.format };

      if (opened?.value.kind === "needs-review") {
        formatChoice = undefined;
        recoveredIntent = intent;
        recovery.openRecovered(opened.value.conflict);
      } else if (opened) {
        await finishOpen({
          ...intent,
          snapshot: opened.value.snapshot,
          preserveRailFocus: mode === "replace" && !wasOverlay && !tab,
          focusOnOpen: focus,
        });
      } else {
        await placeNote(
          path,
          mode,
          (transition) => {
            if (!showNote(transition)) {
              return false;
            }

            if (mode === "replace" && !tab) {
              goNavigation.clearReturn();
            }

            return true;
          },
          true,
        );
      }
    } finally {
      noteTransitions -= 1;
    }
  }

  function linkedNote(event: MouseEvent) {
    if (
      !event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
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
    if (subscribeToGo || !editor?.goState()) {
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

  function railHasFocus() {
    return document.getElementById(railId)?.contains(document.activeElement);
  }

  function closeRail() {
    railOpen = false;

    if (compact) {
      railToggle?.focus();
    } else if (railHasFocus()) {
      documentPane.focus({ preventScroll: true });
    }
  }

  function toggleRail() {
    if (!campaign || emptyCampaign || newNoteOpen) {
      return;
    }

    if (railOpen) {
      closeRail();
    } else {
      railOpen = true;

      if (compact) {
        railToggle?.focus({ preventScroll: true });
      }
    }
  }

  function handleWindowKey(event: KeyboardEvent) {
    handleReadingHistory(event);
    commandHeld = event.metaKey;

    if (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && tabs.length) {
      const shortcut = event.key.toLowerCase();
      const indexedTab = /^[1-8]$/.test(shortcut) ? tabs[Number(shortcut) - 1] : undefined;

      if (shortcut === "w" || indexedTab) {
        event.preventDefault();

        if (!event.repeat && !event.isComposing) {
          if (indexedTab) {
            activateNoteTab(indexedTab.id);
          } else if (activeTab) {
            void closeNoteTab(activeTab.id);
          }
        }

        return;
      }
    }

    if (event.key === "Escape" && formatChoice && !overlayVisible && canNavigate()) {
      dismissFormat();
    }

    if (event.key === "Escape" && overlayVisible && !newNoteOpen) {
      closeRail();
    }

    const primaryModifier = isMac
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;

    if (
      campaign &&
      primaryModifier &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "n"
    ) {
      event.preventDefault();

      if (!event.repeat && !event.isComposing) {
        showNewNote();
      }
    }
  }

  onMount(() => {
    const adjust = () => {
      const railHadFocus = railHasFocus();
      compact = viewport.matches;
      railOpen = !compact;

      if (compact && railHadFocus) {
        void tick().then(() => railToggle?.focus());
      }
    };

    viewport.addEventListener("change", adjust);
    window.addEventListener("keydown", handleGoKey, true);
    const goSubscription = subscribeToGo?.((command) => void goNavigation.run(command));
    const openSubscription = subscribeToOpenFolder?.(() => void openFolder());
    const newNoteSubscription = subscribeToNewNote?.(showNewNote);
    const railSubscription = subscribeToToggleRail?.(toggleRail);
    const closeSubscription = subscribeToClose?.(() => void closeApp());
    const updateSubscription = subscribeToCheckUpdate?.(() => void checkForUpdate("menu"));

    const editorMenuSubscription = subscribeToEditorMenu?.((action) => {
      if (
        !closing &&
        !readingDocument &&
        !formatChoice &&
        !overlayVisible &&
        !review &&
        !closeBlocked
      ) {
        goNavigation.interruptReturn();
        editor?.runMenuAction(action);
      }
    });

    void restore().then(() => checkForUpdate("launch"));

    return () => {
      viewport.removeEventListener("change", adjust);
      window.removeEventListener("keydown", handleGoKey, true);
      void goSubscription?.then((unsubscribe) => unsubscribe());
      void openSubscription?.then((unsubscribe) => unsubscribe());
      void newNoteSubscription?.then((unsubscribe) => unsubscribe());
      void railSubscription?.then((unsubscribe) => unsubscribe());
      void closeSubscription?.then((unsubscribe) => unsubscribe());
      void updateSubscription?.then((unsubscribe) => unsubscribe());
      void editorMenuSubscription?.then((unsubscribe) => unsubscribe());
    };
  });
</script>

<svelte:window
  onkeydown={handleWindowKey}
  onkeyup={(event) => (commandHeld = event.metaKey)}
  onblur={() => (commandHeld = false)}
/>

{#snippet updateControls(offer: UpdateOffer, inRail = false)}
  <UpdateControls
    {inRail}
    {offer}
    stage={updateStage}
    feedback={updateFeedback}
    open={updateOpen}
    activate={activateUpdate}
    check={() => void checkForUpdate("menu")}
    install={() => void installAfterFlush(offer)}
    dismiss={() => (updateOpen = false)}
  />
{/snippet}

<div
  class="window"
  class:with-toolbar={nativeTitleBar || (compact && campaign && !emptyCampaign) || tabs.length}
  class:native-title-bar={nativeTitleBar}
  class:command-held={commandHeld}
  class:with-wide-rail={campaign && !emptyCampaign && !compact && railOpen}
>
  <header data-tauri-drag-region={nativeTitleBar ? "" : undefined}>
    {#if campaign && !emptyCampaign && (compact || tabs.length > 0)}
      <button
        class="rail-toggle"
        type="button"
        aria-label="Notes rail"
        aria-controls={railId}
        aria-expanded={railOpen}
        bind:this={railToggle}
        onclick={toggleRail}
      >
        <span class="rail-icon" aria-hidden="true"></span>
      </button>
    {/if}
    {#if campaign && tabs.length}
      <NoteTabs
        prefix={id}
        {tabs}
        active={activeTab?.id}
        notes={campaign.notes}
        {commandHeld}
        onActivate={activateNoteTab}
        onClose={(tab) => void closeNoteTab(tab)}
      />
    {/if}
    <div class="titlebar-drag-space" data-tauri-drag-region={nativeTitleBar ? "" : undefined}></div>
  </header>
  {#if campaign && !emptyCampaign}
    <div id={railId} class="rail" class:overlay={overlayVisible} hidden={!railOpen}>
      <NotesRail
        hidden={!railOpen}
        notes={campaign.notes}
        current={review?.conflict.path ?? formatChoice?.snapshot.path ?? snapshot?.path}
        onSelect={(path) => openNote(path)}
      />
      {#if updateOffer}
        {@render updateControls(updateOffer, true)}
      {/if}
    </div>
    {#if overlayVisible}
      <button
        class="scrim"
        type="button"
        aria-label="Close notes rail"
        tabindex="-1"
        onclick={closeRail}
      ></button>
    {/if}
  {/if}
  <div class="reading-pane" inert={overlayVisible}>
    {#if checkFeedback}
      <div class="update-status">
        <UpdateControls
          open
          stage="available"
          feedback={checkFeedback}
          activate={activateUpdate}
          check={() => void checkForUpdate("menu")}
          install={() => undefined}
          dismiss={() => (checkFeedback = undefined)}
        />
      </div>
    {:else if emptyCampaign && updateOffer}
      <div class="update-status empty-update">
        {@render updateControls(updateOffer, true)}
      </div>
    {/if}
    {#if campaign && (folderError || noteError || blockedMessage || retainedReturnText || tabFailure || blockedUpdate)}
      <div class="notices">
        {#if folderError}
          <div class="notice">
            <p role="alert">{folderError}</p>
            <button type="button" aria-disabled={opening} onclick={() => void openFolder()}
              >Choose Folder…</button
            >
          </div>
        {/if}
        {#if noteError}
          <p class="notice" role="alert">{noteError}</p>
        {/if}
        {#if tabFailure}
          {@const failure = tabFailure}
          {@const title =
            campaign.notes.find((note) => note.path === failure.path)?.title ?? failure.path}
          <div class="notice">
            <p role="alert">Couldn’t save or recover “{title}”. Its tab is still open.</p>
            <button
              type="button"
              disabled={settlingTab || opening || closing}
              onclick={failure.retry}>Retry</button
            >
          </div>
        {/if}
        {#if blockedUpdate}
          {@const path = blockedUpdate.snapshot.path}
          {@const title = campaign.notes.find((note) => note.path === path)?.title ?? path}
          <div class="notice">
            <p role="alert">Couldn’t save “{title}” before restarting.</p>
            <button type="button" onclick={() => void openNote(path)}>Open Note</button>
          </div>
        {/if}
        {#if retainedReturnText}
          <div class="notice">
            <label>
              Copy the typing from Return
              <textarea readonly value={retainedReturnText}></textarea>
            </label>
            <button
              type="button"
              onclick={() => {
                goNavigation.dismissRetainedText();
                blockedMessage = "";
              }}>Dismiss</button
            >
          </div>
        {/if}
        {#if blockedMessage}
          <p class="notice" role="status">{blockedMessage}</p>
        {/if}
      </div>
    {/if}
    <main
      bind:this={documentPane}
      tabindex="-1"
      aria-label="Campaign document"
      onbeforeinputcapture={goNavigation.bufferReturnInput}
      onkeydowncapture={goNavigation.handleReturnKey}
      oncompositionstartcapture={goNavigation.interruptReturn}
      onpointerdowncapture={goNavigation.interruptReturn}
      onmousedowncapture={linkedNote}
      onclickcapture={openLinkedTab}
      onpastecapture={goNavigation.interruptReturn}
      oncutcapture={goNavigation.interruptReturn}
    >
      {#if !campaign}
        <div class="start">
          <h1>Prep Vibe</h1>
          {#if folderError}
            <p role="alert">{folderError}</p>
          {/if}
          {#if opening}
            <p role="status">Opening campaign…</p>
          {/if}
          <button
            class="primary"
            type="button"
            aria-disabled={opening}
            onclick={() => void openFolder()}
          >
            {folderError ? "Choose Folder…" : "Open Campaign Folder…"}
          </button>
          {#if updateOffer && updateOpen}
            {@render updateControls(updateOffer)}
          {/if}
        </div>
      {:else}
        {#if formatChoice}
          <section class="document" aria-labelledby={`${id}-note-format`}>
            <h1 id={`${id}-note-format`} bind:this={formatHeading} tabindex="-1">
              Choose note format
            </h1>
            <p>{campaign.notes.find((note) => note.path === formatChoice?.snapshot.path)?.title}</p>
            {#if importError}
              <p role="alert">{importError}</p>
            {/if}
            <button
              type="button"
              disabled={opening || closing || settlingTab}
              onclick={() => chooseFormat("pfm")}
            >
              Open as PFM
            </button>
            <button
              type="button"
              disabled={opening || closing || settlingTab}
              onclick={() => chooseFormat("obsidian")}
            >
              Import Obsidian Markdown
            </button>
          </section>
        {/if}
        {#each tabs as tab (tab.id)}
          {#if !tabSessions.find(tab.path)}
            <div
              id={`${id}-panel-${tab.id}`}
              role="tabpanel"
              aria-labelledby={`${id}-tab-${tab.id}`}
              hidden
            ></div>
          {/if}
        {/each}
        {#each editorSessions as opened (opened)}
          {@const active = opened === session && !formatChoice}
          {@const tab = tabs.find((item) => item.path === opened.snapshot.path)}
          {@const reading = opened.view.reading}
          {@const title = campaign.notes.find((note) => note.path === opened.snapshot.path)?.title}
          {@const context = { campaign, path: opened.snapshot.path, title }}
          <div
            class="editor-session"
            class:parked={!active}
            inert={!active}
            id={tab ? `${id}-panel-${tab.id}` : undefined}
            role={tab ? "tabpanel" : undefined}
            aria-labelledby={tab ? `${id}-tab-${tab.id}` : undefined}
          >
            <div class="note-actions">
              <button type="button" onclick={toggleReading}>{reading ? "Edit" : "Read"}</button>
            </div>
            {#if opened.importNotices.length}
              <details class="document import-notices">
                <summary>Import notes</summary>
                <ul>
                  {#each opened.importNotices as notice}
                    <li>{notice}</li>
                  {/each}
                </ul>
              </details>
            {/if}
            <div class="note-body">
              <div class="note-content" inert={!!reading}>
                <NoteEditor
                  bind:this={
                    () => editors.get(opened),
                    (instance) => {
                      if (instance) {
                        editors.set(opened, instance);
                      } else {
                        editors.delete(opened);
                      }
                    }
                  }
                  snapshot={opened.snapshot}
                  {context}
                  {title}
                  onEdit={(step, status) => appendEdit(opened, step, status)}
                  onCreate={onCreateGeneralNote}
                  onBlockedEdit={() => {
                    blockedMessage =
                      "This edit would change hidden metadata. Edit that text in the Markdown file.";
                  }}
                  onAnchorMessage={(message) => {
                    blockedMessage = message;
                  }}
                  onCompositionSettled={showDeferredConflict}
                  onGoState={(state) => {
                    if (opened === session) {
                      goState = state;
                    }
                  }}
                  canEdit={() => canEditNote(opened)}
                />
              </div>
              {#if reading}
                <div class="note-preview" tabindex="-1">
                  <NoteReader
                    {workspace}
                    {context}
                    document={reading}
                    canToggleTasks={canEditNote(opened)}
                    toggleTask={(from) => updateReadingTask(opened, from)}
                  />
                </div>
              {/if}
            </div>
          </div>
        {/each}
        {#if !session && !formatChoice}
          {#if emptyCampaign}
            <section class="empty-campaign" aria-labelledby={`${id}-empty-campaign`}>
              <span class="empty-icon" aria-hidden="true">
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M6 3.5h8l4 4.5v12.5H6zM14 3.5V8h4M9 12h6m-6 4h6" />
                </svg>
              </span>
              <h1 id={`${id}-empty-campaign`}>No notes yet</h1>
              <ul class="shortcuts" aria-label="Active shortcuts">
                <li><kbd>{commandModifier}N</kbd><span>New Note</span></li>
              </ul>
            </section>
          {:else}
            <div class="document"><p class="empty">Choose a note to edit.</p></div>
          {/if}
        {/if}
      {/if}
    </main>
    {#if recoveryWarning}
      <div class="notices save-notice">
        <p class="notice" role="status">{recoveryWarning}</p>
      </div>
    {/if}
    {#if createError}
      <div class="notices save-notice">
        <p class="notice" role="alert">{createError}</p>
      </div>
    {/if}
    {#if saveError && (!tabFailure || tabFailure.path !== snapshot?.path)}
      <div class="notices save-notice">
        <div class="notice">
          <p role="alert"><strong>Couldn’t save changes.</strong> {saveError}</p>
          <button type="button" aria-disabled={savingAgain || closing} onclick={retrySave}
            >Retry</button
          >
        </div>
      </div>
    {/if}
    {#if showGo && (goState?.target || goView.canReturn)}
      <footer aria-label="Go shortcuts">
        {#if goState?.target}<span><kbd>{commandModifier}↵</kbd> Follow</span>{/if}
        {#if goView.canReturn}<span><kbd>{commandModifier}⇧↵</kbd> Return</span>{/if}
      </footer>
    {/if}
  </div>
  <DraftDialogs
    conflict={review?.conflict}
    recovered={review?.origin === "recovered"}
    {choiceError}
    {choosing}
    {closeBlocked}
    closeBlockedPath={exitBlockedSession?.snapshot.path}
    onCancelRecovered={cancelRecovered}
    onChoose={chooseConflict}
    onKeepEditing={keepEditing}
    onDiscard={() => closeApp(true)}
  />
</div>

{#if campaign && newNoteOpen}
  <NewNoteSheet
    {campaign}
    creating={creatingNote}
    onCreate={createNote}
    onDismiss={dismissNewNote}
  />
{/if}

<style>
  .window {
    background: var(--canvas);
    display: grid;
    grid-template-areas: "document";
    grid-template-rows: minmax(0, 1fr);
    height: 100dvh;
    isolation: isolate;
    position: relative;
  }

  .with-toolbar {
    --window-title-bar-height: 44px;
    grid-template-areas: "toolbar" "document";
    grid-template-rows: var(--window-title-bar-height) minmax(0, 1fr);
  }

  .with-wide-rail {
    grid-template-areas: "rail document";
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
  }

  .with-wide-rail.with-toolbar {
    grid-template-areas: "toolbar toolbar" "rail document";
  }

  header {
    display: none;
  }

  .with-toolbar header {
    align-items: center;
    background: var(--canvas);
    display: flex;
    gap: 8px;
    grid-area: toolbar;
    min-width: 0;
    padding-inline: 12px 16px;
  }

  .native-title-bar header {
    padding-inline-start: 78px;
  }

  .titlebar-drag-space {
    align-self: stretch;
    flex: 1;
    min-width: 8px;
  }

  button.rail-toggle {
    align-items: center;
    border: 0;
    color: var(--secondary);
    display: grid;
    flex: none;
    height: 28px;
    padding: 0;
    place-items: center;
    width: 27px;
  }

  button {
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    padding: 6px 11px;
  }

  button:hover {
    background: var(--hover);
  }

  button[aria-disabled="true"] {
    cursor: progress;
  }

  .rail-icon {
    border: 1px solid currentColor;
    border-radius: 2px;
    display: inline-block;
    height: 11px;
    position: relative;
    width: 14px;
  }

  .rail-icon::before {
    border-inline-end: 1px solid currentColor;
    content: "";
    inset: 0 auto 0 4px;
    position: absolute;
  }

  .rail {
    background: var(--rail);
    display: grid;
    grid-area: rail;
    grid-template-rows: minmax(0, 1fr) auto;
    min-height: 0;
    width: var(--rail-width);
  }

  .update-status {
    position: absolute;
    inset: auto var(--footer-inset) 40px auto;
    z-index: 1;
  }

  .empty-update {
    width: min(var(--rail-width), calc(100% - 2 * var(--footer-inset)));
  }

  .reading-pane {
    display: flex;
    flex-direction: column;
    grid-area: document;
    min-height: 0;
    min-width: 0;
    position: relative;
  }

  main {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
  }

  main:focus {
    outline: none;
  }

  .start {
    align-content: center;
    justify-items: center;
    display: grid;
    min-height: 100%;
    padding: 24px;
    text-align: center;
  }

  .start h1 {
    margin: 0 0 20px;
  }

  .start p {
    color: var(--secondary);
    max-width: 46ch;
    margin: 0 0 16px;
  }

  .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--primary-ink);
  }

  .primary:hover {
    background: var(--focus);
  }

  .document,
  .notices {
    margin-inline: auto;
    max-width: calc(620px + 2 * var(--editor-gutter));
    padding-inline: var(--editor-gutter);
    width: 100%;
  }

  .document {
    padding-block: var(--editor-top) 48px;
  }

  .notices {
    display: grid;
    gap: 8px;
    padding-block-start: 12px;
  }

  h1 {
    font: 500 var(--title-size)/1.17 var(--title-family);
    letter-spacing: -0.032em;
  }

  .editor-session {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .editor-session.parked {
    inset: 0;
    position: absolute;
    visibility: hidden;
  }

  footer {
    bottom: 10px;
    color: var(--secondary);
    display: flex;
    flex-wrap: wrap;
    font-size: 11px;
    gap: 12px;
    justify-content: flex-end;
    pointer-events: none;
    position: absolute;
    right: 24px;
  }

  footer span {
    background: var(--canvas);
    pointer-events: auto;
    white-space: nowrap;
  }

  footer span:hover,
  kbd {
    color: var(--ink);
  }

  kbd {
    font: inherit;
    font-weight: 600;
  }

  .note-actions {
    align-self: end;
    padding: 8px var(--editor-gutter) 0;
  }

  .note-body {
    flex: 1;
    min-height: 0;
    position: relative;
  }

  .note-content {
    height: 100%;
  }

  .note-content[inert] {
    visibility: hidden;
  }

  .note-preview {
    inset: 0;
    overflow: auto;
    position: absolute;
  }

  .note-preview:focus {
    outline: none;
  }

  .window.command-held :global([data-note-path]) {
    cursor: pointer;
  }

  .import-notices {
    padding-block: 12px;
  }

  .save-notice {
    padding-block: 0 12px;
  }

  .save-notice:last-of-type {
    padding-block-end: 32px;
  }

  .empty {
    color: var(--secondary);
    margin-top: 0;
  }

  .empty-campaign {
    display: grid;
    justify-items: center;
    min-height: 100%;
    padding: 24px;
    place-content: center;
    text-align: center;
  }

  .empty-icon {
    background: var(--elevated);
    border-radius: 6px;
    color: var(--secondary);
    display: grid;
    height: 44px;
    margin-bottom: 20px;
    place-items: center;
    width: 44px;
  }

  .empty-campaign h1 {
    font: 600 20px/1.3 var(--chrome-family);
    letter-spacing: 0;
    margin: 0 0 14px;
  }

  .shortcuts {
    color: var(--secondary);
    display: grid;
    gap: 8px;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .shortcuts li {
    align-items: center;
    display: flex;
    gap: 8px;
    justify-content: center;
  }

  .shortcuts kbd {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    padding: 2px 6px;
  }

  .notice {
    background: var(--elevated);
    border-radius: var(--control-radius);
    color: var(--danger);
    margin: 0;
    padding: 12px;
  }

  .notice > p {
    margin: 0 0 8px;
  }

  @media (width < 840px) {
    header {
      position: relative;
      z-index: 3;
    }

    .rail.overlay {
      box-shadow: 12px 0 32px rgb(0 0 0 / 30%);
      inset: var(--window-title-bar-height) auto 0 0;
      position: absolute;
      z-index: 2;
    }

    .scrim {
      background: rgb(0 0 0 / 24%);
      border: 0;
      border-radius: 0;
      inset: var(--window-title-bar-height) 0 0;
      position: absolute;
      z-index: 1;
    }

    .scrim:hover {
      background: rgb(0 0 0 / 24%);
    }
  }
</style>
