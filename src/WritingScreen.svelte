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

  type EditingSession = {
    snapshot: Snapshot;
    draft: NoteDraft;
    importNotices: readonly string[];
  };

  type Props = {
    workspace: CampaignWorkspace;
    appUpdate?: AppUpdate;
    subscribeToCheckUpdate?: Subscribe;
    subscribeToOpenFolder?: Subscribe;
    subscribeToNewNote?: Subscribe;
    subscribeToToggleRail?: Subscribe;
    subscribeToClose?: Subscribe;
    subscribeToGo?: (run: (command: GoCommand) => void) => Promise<() => void>;
    subscribeToEditorMenu?: (run: (action: EditorMenuAction) => void) => Promise<() => void>;
    requestExit?: (discard?: Pick<DraftChanges, "workspace" | "path">) => Promise<void>;
  };

  let {
    workspace,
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
  let session = $state.raw<EditingSession>();
  const snapshot = $derived(session?.snapshot);
  const draft = $derived(session?.draft);
  let goState = $state.raw<EditorGoState>();
  const editors = new SvelteMap<EditingSession, NoteEditor>();
  const editor = $derived(session && editors.get(session));

  let readingDocument = $state.raw<ReturnType<NoteEditor["readDocument"]>>();
  let formatChoice = $state<Snapshot>();
  let importError = $state("");
  let formatHeading = $state<HTMLHeadingElement>();
  let opening = $state(true);
  let folderError = $state("");
  let noteError = $state("");
  let saveError = $state("");
  let createError = $state("");
  let newNoteOpen = $state(false);
  let creatingNote = $state(false);
  let savingAgain = $state(false);
  let review = $state.raw<ConflictReview>();

  const recovery = draftRecovery((current) => {
    review = current;
  });

  let recoveryWarning = $state("");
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
  let preview = $state<HTMLDivElement>();
  let updateOffer = $state<UpdateOffer>();
  let updateStage = $state<UpdateStage>("available");
  let updateFeedback = $state<UpdateFeedback>();
  let updateOpen = $state(false);
  let checkFeedback = $state<UpdateFeedback>();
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
        recoveryWarning,
        target: state.target,
      };
    },
    findEditor: (parked) => editors.get(parked),
    flushBeforeLeaving,
    async showLinkedSnapshot(destination) {
      noteError = "";
      blockedMessage = "";
      session = undefined;
      openSnapshot(destination);
      await tick();

      if (formatChoice) {
        formatHeading?.focus();
      } else {
        editor?.focus();
      }
    },
    showSession(next, warning) {
      flushSync(() => {
        noteError = "";
        blockedMessage = "";
        session = next;
        recoveryWarning = warning;
      });
    },
    report(event) {
      switch (event.kind) {
        case "started":
          noteRequest += 1;
          break;
        case "changed":
          goView = event.view;

          if (!event.view.running) {
            goState = editor?.goState();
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

  const editorSessions = $derived(
    [...new Set([session, ...goView.parkedSessions])].filter(
      (opened): opened is EditingSession => opened !== undefined,
    ),
  );

  const emptyCampaign = $derived(campaign?.notes.length === 0);
  const overlayVisible = $derived(!emptyCampaign && compact && railOpen);

  const noteContext = $derived(
    campaign && snapshot ? { campaign, path: snapshot.path } : undefined,
  );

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
      !savingAgain
    );
  }

  const showGo = $derived(!going && goInteractionAvailable() && goState?.available);
  const isMac = /Mac/.test(navigator.platform);
  const commandModifier = isMac ? "⌘" : "Ctrl+";

  function setCampaign(opened: Campaign) {
    noteRequest += 1;
    campaign = opened;
    session = undefined;
    goNavigation.clearReturn();
    readingDocument = undefined;
    formatChoice = undefined;
    importError = "";
    saveError = "";
    createError = "";
    recoveryWarning = "";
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
      if (!(await flushBeforeLeaving()) || review) {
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
      }
    }
  }

  function appendEdit(step: EditStep, status: "pending" | "saved") {
    blockedMessage = "";

    if (status === "pending") {
      draft?.append(step);
    }

    goNavigation.recordEdit(step);
  }

  async function flushBeforeLeaving() {
    if (editor?.isCreating()) {
      blockedMessage = "Wait for the new note to finish.";

      return false;
    }

    if (editor?.isComposing()) {
      blockedMessage = "Finish composing text before leaving this note.";

      return false;
    }

    const saved = await draft?.flush();

    if (editor?.isComposing()) {
      blockedMessage = "Finish composing text before leaving this note.";

      return false;
    }

    return saved !== false && !editor?.isCreating();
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
      going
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
      mountSnapshot(result.value, "pfm");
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
    if (!draft || !campaign || !snapshot || opening || closing || review || closeBlocked) {
      return;
    }

    createError = "";
    const result = await draft.createAndLink(plan);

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
    recoveryWarning = "";

    return { plan, context: { campaign, path: snapshot.path } };
  }

  function showDeferredConflict() {
    if (!newNoteOpen && !goNavigation.isReturning() && !editor?.isComposing()) {
      recovery.revealDeferred();
    }
  }

  function handleSaveStatus(status: DraftStatus) {
    const error = recovery.trackSave(status);
    saveError = error ? errorMessage(error) : "";

    if (status.kind === "saved") {
      recoveryWarning = status.recoveryWarning ?? "";
    }

    showDeferredConflict();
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
    if (!campaign || closing || closeBlocked) {
      return;
    }

    const currentCampaign = campaign;
    const currentSession = session;

    const accepted = await recovery.choose(
      choice,
      {
        workspace,
        handle: currentCampaign.workspace,
        active: currentSession
          ? { draft: currentSession.draft, path: currentSession.snapshot.path }
          : undefined,
      },
      (resolution) => {
        switch (resolution.kind) {
          case "deleted":
            if (campaign) {
              campaign = {
                ...campaign,
                notes: campaign.notes.filter((note) => note.path !== resolution.path),
              };
            }

            if (snapshot?.path === resolution.path) {
              session = undefined;
              readingDocument = undefined;
            }

            break;
          case "kept-live":
            readingDocument = undefined;
            break;
          case "open":
            if (detectNoteFormat(resolution.snapshot.markdownLf) === "marked-pfm") {
              mountSnapshot(resolution.snapshot, "pfm");
            } else {
              session = undefined;
              readingDocument = undefined;
              importError = "";
              formatChoice = resolution.snapshot;
            }

            break;
        }

        recoveryWarning = resolution.warning;
        blockedMessage = "";
      },
    );

    if (accepted) {
      await tick();

      if (formatChoice) {
        formatHeading?.focus();
      } else if (!snapshot) {
        documentPane.focus();
      } else {
        editor?.focus();
      }
    }
  }

  function keepEditing() {
    closeBlocked = false;

    if (!review) {
      void tick().then(() => editor?.focus());
      void draft?.flush();
    }
  }

  async function closeApp(discard = false) {
    if (
      opening ||
      closing ||
      newNoteOpen ||
      choosing ||
      going ||
      !requestExit ||
      (closeBlocked && !discard)
    ) {
      return;
    }

    if (retainedReturnText) {
      blockedMessage = "Copy or dismiss the retained typing before closing.";

      return;
    }

    if (editor?.isCreating()) {
      blockedMessage = "Wait for the new note to finish.";

      return;
    }

    if (!discard && editor?.isComposing()) {
      blockedMessage = "Finish composing text before closing this note.";

      return;
    }

    closing = true;
    exiting = true;
    noteRequest += 1;

    try {
      if (discard && campaign && snapshot) {
        await requestExit({ workspace: campaign.workspace, path: snapshot.path });
      } else if (discard || (await draft?.recoverBeforeClose()) !== "keep-open") {
        await requestExit();
      } else {
        closeBlocked = true;
      }
    } finally {
      exiting = false;
      closing = false;
    }
  }

  async function openFolder() {
    if (opening || closing || newNoteOpen || review || closeBlocked || going) {
      return;
    }

    const focused = document.activeElement;
    opening = true;
    noteRequest += 1;

    if (!(await flushBeforeLeaving())) {
      opening = false;

      if (overlayVisible) {
        closeRail();
      }

      return;
    }

    changingCampaign = true;
    const outcome = await chooseCampaign(workspace);
    changingCampaign = false;
    opening = false;

    if (Result.isFailure(outcome)) {
      folderError = errorMessage(outcome.error);

      if (overlayVisible) {
        closeRail();

        return;
      }
    } else if (Option.isSome(outcome.value)) {
      folderError = "";
      setCampaign(outcome.value.value);
      await tick();
      documentPane.focus();

      return;
    }

    await tick();

    if (focused instanceof HTMLElement && focused.isConnected) {
      focused.focus({ preventScroll: true });
    }
  }

  function mountSnapshot(opened: Snapshot, format: NoteFormat) {
    if (!campaign) {
      return false;
    }

    const prepared = prepareNote(opened, format);

    if (Result.isFailure(prepared)) {
      importError = prepared.error;

      return false;
    }

    session = {
      snapshot: prepared.value.snapshot,
      draft: new NoteDraft(
        workspace,
        campaign.workspace,
        opened.path,
        opened.revision,
        handleSaveStatus,
        prepared.value.preparation,
      ),
      importNotices: prepared.value.notices,
    };
    readingDocument = undefined;
    formatChoice = undefined;
    importError = "";
    recoveryWarning = "";
    createError = "";

    return true;
  }

  function openSnapshot(opened: Snapshot) {
    if (detectNoteFormat(opened.markdownLf) === "marked-pfm") {
      mountSnapshot(opened, "pfm");
    } else {
      formatChoice = opened;
      importError = "";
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

  function canEditNote(opened: EditingSession) {
    return (
      opened === session && !changingCampaign && !closing && !exiting && !review && !closeBlocked
    );
  }

  async function updateReadingTask(from: number) {
    if (!readingDocument || !editor?.toggleTask(from)) {
      return;
    }

    const focusTask = preview?.contains(document.activeElement);
    readingDocument = editor.readDocument();

    if (focusTask) {
      await tick();
      preview
        ?.querySelector<HTMLInputElement>(`input[data-marker="${from}"]`)
        ?.focus({ preventScroll: true });
    }
  }

  function handleReadingHistory(event: KeyboardEvent) {
    const modifier = isMac ? event.metaKey : event.ctrlKey;

    if (
      !readingDocument ||
      !session ||
      !canEditNote(session) ||
      !modifier ||
      event.altKey ||
      event.key.toLowerCase() !== "z" ||
      !preview?.contains(document.activeElement)
    ) {
      return;
    }

    if (editor?.runHistory(event.shiftKey)) {
      event.preventDefault();
      readingDocument = editor.readDocument();
      void tick().then(() => preview?.focus({ preventScroll: true }));
    }
  }

  async function chooseFormat(format: NoteFormat) {
    if (!formatChoice || opening || closing) {
      return;
    }

    noteRequest += 1;

    if (mountSnapshot(formatChoice, format)) {
      await tick();
      editor?.focus();
    }
  }

  async function openNote(path: NotePath) {
    if (!campaign || opening || closing || newNoteOpen || review || closeBlocked || going) {
      return;
    }

    noteTransitions += 1;

    try {
      const request = ++noteRequest;
      const currentCampaign = campaign;
      const wasOverlay = overlayVisible;

      if (path === snapshot?.path) {
        noteError = "";
        formatChoice = undefined;
        importError = "";
        railOpen = wasOverlay ? false : railOpen;
        await tick();
        editor?.focus();

        return;
      }

      const outcome = await selectNote(workspace, currentCampaign, path);

      if (request !== noteRequest || closing) {
        return;
      }

      if (Result.isFailure(outcome)) {
        noteError = errorMessage(outcome.error);
      } else {
        const saved = await flushBeforeLeaving();

        if (request !== noteRequest || closing) {
          return;
        }

        if (saved) {
          goNavigation.clearReturn();
          noteError = "";
          blockedMessage = "";
          const opened = outcome.value;

          if (opened.kind === "needs-review") {
            formatChoice = undefined;
            recovery.openRecovered(opened.conflict);
          } else {
            openSnapshot(opened.snapshot);
          }
        }
      }

      if (wasOverlay) {
        railOpen = false;
      }

      if (formatChoice) {
        await tick();
        formatHeading?.focus();
      } else if (wasOverlay) {
        await tick();

        if (Result.isSuccess(outcome)) {
          editor?.focus();
        } else {
          documentPane.focus({ preventScroll: true });
        }
      }
    } finally {
      noteTransitions -= 1;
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
    const openSubscription = subscribeToOpenFolder?.(openFolder);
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

<svelte:window onkeydown={handleWindowKey} />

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
  class:with-campaign={campaign && !emptyCampaign}
  class:with-wide-rail={campaign && !emptyCampaign && !compact && railOpen}
>
  {#if campaign && !emptyCampaign}
    <header>
      <button
        class="rail-toggle"
        type="button"
        aria-label="Notes rail"
        aria-controls={railId}
        aria-expanded={overlayVisible}
        bind:this={railToggle}
        onclick={toggleRail}
      >
        <span class="rail-icon" aria-hidden="true"></span>
        Notes
      </button>
    </header>
    <div id={railId} class="rail" class:overlay={overlayVisible} hidden={!railOpen}>
      <NotesRail
        hidden={!railOpen}
        notes={campaign.notes}
        current={review?.conflict.path ?? formatChoice?.path ?? snapshot?.path}
        onSelect={openNote}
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
    {#if campaign && (folderError || noteError || blockedMessage || retainedReturnText)}
      <div class="notices">
        {#if folderError}
          <div class="notice">
            <p role="alert">{folderError}</p>
            <button type="button" aria-disabled={opening} onclick={openFolder}
              >Choose Folder…</button
            >
          </div>
        {/if}
        {#if noteError}
          <p class="notice" role="alert">{noteError}</p>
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
          <button class="primary" type="button" aria-disabled={opening} onclick={openFolder}>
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
            <p>{campaign.notes.find((note) => note.path === formatChoice?.path)?.title}</p>
            {#if importError}
              <p role="alert">{importError}</p>
            {/if}
            <button type="button" disabled={opening || closing} onclick={() => chooseFormat("pfm")}>
              Open as PFM
            </button>
            <button
              type="button"
              disabled={opening || closing}
              onclick={() => chooseFormat("obsidian")}
            >
              Import Obsidian Markdown
            </button>
          </section>
        {/if}
        {#each editorSessions as opened (opened)}
          {@const active = opened === session}
          {@const title = campaign.notes.find((note) => note.path === opened.snapshot.path)?.title}
          {@const context = { campaign, path: opened.snapshot.path, title }}
          <div
            class="editor-session"
            class:parked={!active}
            inert={!active}
            hidden={active && !!formatChoice}
          >
            <div class="note-actions">
              <button type="button" onclick={toggleReading}
                >{readingDocument ? "Edit" : "Read"}</button
              >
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
              <div class="note-content" inert={active && !!readingDocument}>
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
                  onEdit={appendEdit}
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
              {#if active && readingDocument && noteContext}
                <div class="note-preview" bind:this={preview} tabindex="-1">
                  <NoteReader
                    {workspace}
                    {context}
                    document={readingDocument}
                    canToggleTasks={canEditNote(opened)}
                    toggleTask={updateReadingTask}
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
    {#if saveError}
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
</div>

{#if campaign && newNoteOpen}
  <NewNoteSheet
    {campaign}
    creating={creatingNote}
    onCreate={createNote}
    onDismiss={dismissNewNote}
  />
{/if}

<DraftDialogs
  conflict={review?.conflict}
  recovered={review?.origin === "recovered"}
  {choiceError}
  {choosing}
  {closeBlocked}
  onChoose={chooseConflict}
  onKeepEditing={keepEditing}
  onDiscard={() => closeApp(true)}
/>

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

  .with-wide-rail {
    grid-template-areas: "rail document";
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
  }

  header {
    display: none;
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
    border-inline-end: 1px solid var(--divider);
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

  .editor-session[hidden] {
    display: none;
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
    .with-campaign {
      grid-template-areas: "toolbar" "document";
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 45px minmax(0, 1fr);
    }

    header {
      align-items: center;
      border-bottom: 1px solid var(--divider);
      display: flex;
      grid-area: toolbar;
      padding-inline: var(--footer-inset);
      position: relative;
      z-index: 3;
    }

    .rail-toggle {
      align-items: center;
      display: inline-flex;
      gap: 6px;
    }

    .rail.overlay {
      box-shadow: 12px 0 32px rgb(0 0 0 / 30%);
      inset: 45px auto 0 0;
      position: absolute;
      z-index: 2;
    }

    .scrim {
      background: rgb(0 0 0 / 24%);
      border: 0;
      border-radius: 0;
      inset: 45px 0 0;
      position: absolute;
      z-index: 1;
    }

    .scrim:hover {
      background: rgb(0 0 0 / 24%);
    }
  }
</style>
