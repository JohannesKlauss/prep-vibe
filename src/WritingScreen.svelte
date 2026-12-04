<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Option } from "byenull";
  import { flushSync, onMount, tick } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import {
    mapReturnPoint,
    restoreFailed,
    type CapturedReturnPoint,
    type GoCommand,
    type NavigationError,
  } from "./go-command";
  import type { EditorGoState } from "./note-editor";
  import DraftDialogs from "./DraftDialogs.svelte";
  import NoteEditor from "./NoteEditor.svelte";
  import NoteReader from "./NoteReader.svelte";
  import type { EditorMenuAction } from "./editor-menu";
  import { NoteDraft, type DraftStatus } from "./draft";
  import { detectNoteFormat, prepareNote, type NoteFormat } from "./note-import";
  import NotesRail from "./NotesRail.svelte";
  import {
    chooseCampaign,
    restoreLastCampaign,
    selectNote,
    type Campaign,
    type CampaignWorkspace,
    type Conflict,
    type ConflictChoice,
    type CreatePlan,
    type DraftChanges,
    type EditStep,
    type NotePath,
    type Snapshot,
  } from "./campaign-workspace";

  type Subscribe = (openFolder: () => void) => Promise<() => void>;

  type ConflictReview = { conflict: Conflict; origin: "live" | "recovered" } & (
    | { kind: "ready"; error?: string }
    | { kind: "choosing" }
  );

  type EditingSession = {
    snapshot: Snapshot;
    draft: NoteDraft;
    importNotices: readonly string[];
  };

  type ReturnSession = {
    session: EditingSession;
    position: CapturedReturnPoint;
    edits: EditStep[];
    recoveryWarning: string;
  };

  type ReturnAttempt = { destination: NoteEditor; text: string };

  type Props = {
    workspace: CampaignWorkspace;
    subscribeToOpenFolder?: Subscribe;
    subscribeToToggleRail?: Subscribe;
    subscribeToClose?: Subscribe;
    subscribeToGo?: (run: (command: GoCommand) => void) => Promise<() => void>;
    subscribeToEditorMenu?: (run: (action: EditorMenuAction) => void) => Promise<() => void>;
    requestExit?: (discard?: Pick<DraftChanges, "workspace" | "path">) => Promise<void>;
  };

  let {
    workspace,
    subscribeToOpenFolder,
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
  let returnSession = $state.raw<ReturnSession>();
  let restoringSession = $state.raw<EditingSession>();
  let following: ReturnSession | undefined;
  let returning: ReturnAttempt | undefined;
  let retainedReturnText = $state("");
  let going = $state(false);
  let goState = $state.raw<EditorGoState>();
  const editors = new SvelteMap<EditingSession, NoteEditor>();
  const editor = $derived(session && editors.get(session));

  const editorSessions = $derived(
    [...new Set([session, returnSession?.session, restoringSession])].filter(
      (opened): opened is EditingSession => opened !== undefined,
    ),
  );

  let readingDocument = $state.raw<ReturnType<NoteEditor["readDocument"]>>();
  let formatChoice = $state<Snapshot>();
  let importError = $state("");
  let formatHeading = $state<HTMLHeadingElement>();
  let opening = $state(true);
  let folderError = $state("");
  let noteError = $state("");
  let saveError = $state("");
  let createError = $state("");
  let savingAgain = $state(false);
  let review = $state<ConflictReview>();
  let deferredConflict: Conflict | undefined;
  let recoveryWarning = $state("");
  const choosing = $derived(review?.kind === "choosing");
  const choiceError = $derived(review?.kind === "ready" ? (review.error ?? "") : "");
  let closeBlocked = $state(false);
  let blockedMessage = $state("");
  let changingCampaign = false;
  let closing = $state(false);
  let exiting = false;
  let noteRequest = 0;
  let railToggle = $state<HTMLButtonElement>();
  let documentPane: HTMLElement;

  const overlayVisible = $derived(compact && railOpen);

  const noteContext = $derived(
    campaign && snapshot ? { campaign, path: snapshot.path } : undefined,
  );

  function goInteractionAvailable() {
    return (
      !opening &&
      !closing &&
      !readingDocument &&
      !formatChoice &&
      !overlayVisible &&
      !review &&
      !closeBlocked &&
      !savingAgain
    );
  }

  function activeGoEditor() {
    return goInteractionAvailable() && editor?.goState()?.available ? editor : undefined;
  }

  const showGo = $derived(!going && goInteractionAvailable() && goState?.available);
  const goModifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";

  function setCampaign(opened: Campaign) {
    noteRequest += 1;
    campaign = opened;
    session = undefined;
    returnSession = undefined;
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

  function appendEdit(step: EditStep, status: "pending" | "saved") {
    blockedMessage = "";

    if (status === "pending") {
      draft?.append(step);
    }

    following?.edits.push(step);
    interruptReturn();
  }

  function settleReturnInput(attempt: ReturnAttempt, target: NoteEditor) {
    if (returning !== attempt) {
      return;
    }

    returning = undefined;

    if (attempt.text) {
      if (!target.insertTypedText(attempt.text)) {
        retainedReturnText += attempt.text;
      } else if (target === attempt.destination) {
        blockedMessage = "Return stopped. Your typing stayed in this note.";
      }
    }

    showDeferredConflict();
  }

  function interruptReturn() {
    if (returning) {
      settleReturnInput(returning, returning.destination);
    }
  }

  function handleReturnKey(event: KeyboardEvent) {
    if (!returning || ["Alt", "AltGraph", "Control", "Meta", "Shift"].includes(event.key)) {
      return;
    }

    const typesText =
      Array.from(event.key).length === 1 &&
      !event.metaKey &&
      (!event.ctrlKey || event.getModifierState("AltGraph"));

    if (!typesText) {
      interruptReturn();
    }
  }

  function bufferReturnInput(event: InputEvent) {
    if (!returning) {
      return;
    }

    if (event.cancelable && event.inputType === "insertText" && !event.isComposing && event.data) {
      returning.text += event.data;
      event.preventDefault();
    } else {
      interruptReturn();
    }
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
    if (deferredConflict && !returning && !editor?.isComposing()) {
      review = { kind: "ready", conflict: deferredConflict, origin: "live" };
      deferredConflict = undefined;
    }
  }

  function handleSaveStatus(status: DraftStatus) {
    const error = status.kind === "failed" ? status.error : undefined;
    deferredConflict = error?.kind === "conflict" ? error.conflict : undefined;
    saveError = error && error.kind !== "conflict" ? errorMessage(error) : "";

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
    if (!campaign || !review || choosing || closing || closeBlocked) {
      return;
    }

    const pending = review;
    const { conflict, origin } = pending;
    review = { kind: "choosing", conflict, origin };

    try {
      const previousRecovery = await draft?.finishRecovery();
      const outcome = await workspace.applyConflictChoice(campaign.workspace, conflict.id, choice);

      if (Result.isFailure(outcome)) {
        const error = outcome.error;

        if (error.kind === "unconfirmed") {
          review = { kind: "ready", conflict, origin, error: error.message };

          return;
        }

        const refreshed =
          error.kind === "conflict" && error.conflict.path === conflict.path
            ? error.conflict
            : undefined;

        const reason = refreshed
          ? "The external version changed again. Review it before choosing."
          : errorMessage(error);

        const recovery =
          origin === "recovered" || (previousRecovery && Result.isSuccess(previousRecovery))
            ? previousRecovery
            : await draft?.recover();

        const recoveryMessage =
          origin === "recovered" || (recovery && Result.isSuccess(recovery))
            ? "A local recovery copy is available."
            : "Prep Vibe couldn’t make a local recovery copy.";

        review = {
          kind: "ready",
          conflict: refreshed ?? conflict,
          origin,
          error: `${reason} ${recoveryMessage}`,
        };

        return;
      }

      const resolution = outcome.value;
      const accepted = resolution.snapshot;

      if (accepted && accepted.path !== conflict.path) {
        review = {
          kind: "ready",
          conflict,
          origin,
          error: "Prep Vibe couldn’t confirm the selected version.",
        };

        return;
      }

      if (!accepted) {
        campaign = {
          ...campaign,
          notes: campaign.notes.filter((note) => note.path !== conflict.path),
        };

        if (snapshot?.path === conflict.path) {
          session = undefined;
          readingDocument = undefined;
        }
      } else if (resolution.choice === "prep-vibe" && origin === "live" && draft) {
        draft.accept(accepted.revision);
        readingDocument = undefined;
      } else if (detectNoteFormat(accepted.markdownLf) === "marked-pfm") {
        mountSnapshot(accepted, "pfm");
      } else {
        session = undefined;
        readingDocument = undefined;
        importError = "";
        formatChoice = accepted;
      }

      const acknowledged =
        resolution.choice !== choice
          ? resolution.choice === "prep-vibe"
            ? "Prep Vibe already kept its version."
            : "Prep Vibe already kept the external version."
          : "";

      recoveryWarning = [acknowledged, resolution.recoveryWarning].filter(Boolean).join(" ");
      review = undefined;
      blockedMessage = "";
      await tick();

      if (formatChoice) {
        formatHeading?.focus();
      } else if (!snapshot) {
        documentPane.focus();
      } else {
        editor?.focus();
      }
    } catch {
      review = {
        kind: "ready",
        conflict,
        origin,
        error: "Prep Vibe couldn’t confirm the selected version. Try again.",
      };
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
    if (opening || closing || choosing || going || !requestExit || (closeBlocked && !discard)) {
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
    if (opening || closing || review || closeBlocked || going) {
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
    if (going) {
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
    if (!campaign || opening || closing || review || closeBlocked || going) {
      return;
    }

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
        returnSession = undefined;
        noteError = "";
        blockedMessage = "";
        const opened = outcome.value;

        if (opened.kind === "needs-review") {
          formatChoice = undefined;
          review = { kind: "ready", conflict: opened.conflict, origin: "recovered" };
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
  }

  async function followLink(
    target: NotePath,
    activeCampaign: Campaign,
    origin: ReturnSession,
  ): Result.ResultAsync<void, NavigationError> {
    following = origin;
    const { workspace: handle } = activeCampaign;
    const read = await workspace.readNote(handle, target);

    if (Result.isFailure(read)) {
      return read;
    }

    // Opening the draft registers the editable revision and checks local recovery.
    const opened = await workspace.openDraft(handle, read.value.path);

    if (Result.isFailure(opened)) {
      return opened;
    }

    if (opened.value.kind === "needs-review") {
      return Result.fail({
        kind: "note-unavailable",
        message: "Open the linked note from the Notes Rail to review its recovered changes.",
      });
    }

    if (!activeGoEditor() || !(await flushBeforeLeaving()) || !activeGoEditor()) {
      return Result.succeed(undefined);
    }

    const destination = opened.value.snapshot;
    origin.recoveryWarning = recoveryWarning;
    following = undefined;
    noteError = "";
    blockedMessage = "";

    returnSession = origin;
    session = undefined;
    openSnapshot(destination);
    await tick();

    if (formatChoice) {
      formatHeading?.focus();
    } else {
      editor?.focus();
    }

    return Result.succeed(undefined);
  }

  async function returnToDraft(
    origin: ReturnSession,
    current: EditingSession,
    destination: NoteEditor,
  ): Result.ResultAsync<void, NavigationError> {
    const mapped = mapReturnPoint(origin.position, origin.edits);
    const originEditor = editors.get(origin.session);

    if (Option.isNone(mapped) || !originEditor) {
      return restoreFailed();
    }

    const attempt: ReturnAttempt = { destination, text: "" };
    let inputEditor = destination;
    returning = attempt;

    try {
      if (!(await flushBeforeLeaving()) || returning !== attempt || !activeGoEditor()) {
        return Result.succeed(undefined);
      }

      const restored = await originEditor.restoreReturnPoint(mapped.value);

      if (!restored || Result.isFailure(restored)) {
        return restored ?? restoreFailed();
      }

      if (returning !== attempt || !activeGoEditor()) {
        return Result.succeed(undefined);
      }

      const previousWarning = recoveryWarning;
      flushSync(() => {
        noteError = "";
        blockedMessage = "";
        restoringSession = current;
        session = origin.session;
        recoveryWarning = origin.recoveryWarning;
      });

      let focused = false;

      try {
        focused = originEditor.focusReturnPoint(mapped.value);
      } finally {
        if (!focused) {
          flushSync(() => {
            session = current;
            recoveryWarning = previousWarning;
            restoringSession = undefined;
          });
          editor?.focus();
        }
      }

      if (!focused) {
        return restoreFailed();
      }

      returnSession = undefined;
      restoringSession = undefined;
      inputEditor = originEditor;

      return restored;
    } finally {
      settleReturnInput(attempt, inputEditor);
    }
  }

  async function dispatchGoCommand(command: GoCommand) {
    const activeEditor = activeGoEditor();
    const target = activeEditor?.goState()?.target;
    const current = session;
    const activeCampaign = campaign;
    const origin = returnSession;

    if (
      going ||
      !activeEditor ||
      !current ||
      !activeCampaign ||
      (command === "follow" ? !target : !origin)
    ) {
      return;
    }

    going = true;
    noteRequest += 1;

    try {
      let outcome: Result.Result<void, NavigationError> | undefined;

      if (command === "follow" && target) {
        const position = activeEditor.captureReturnPoint();

        if (position) {
          outcome = await followLink(target, activeCampaign, {
            session: current,
            position,
            edits: [],
            recoveryWarning,
          });
        }
      } else if (command === "return" && origin) {
        outcome = await returnToDraft(origin, current, activeEditor);
      }

      if (outcome) {
        noteError = Result.isFailure(outcome) ? errorMessage(outcome.error) : "";
      }
    } catch {
      noteError =
        command === "return"
          ? "Prep Vibe couldn’t restore the draft position. You can try Return again."
          : "Prep Vibe couldn’t open the linked note.";
    } finally {
      following = undefined;
      going = false;
      goState = editor?.goState();
    }
  }

  function handleGoKey(event: KeyboardEvent) {
    if (
      !subscribeToGo &&
      !event.isComposing &&
      event.key === "Enter" &&
      (/Mac/.test(navigator.platform)
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey) &&
      !event.altKey &&
      editor?.goState()
    ) {
      if (!event.repeat) {
        void dispatchGoCommand(event.shiftKey ? "return" : "follow");
      }

      event.preventDefault();
      event.stopPropagation();
    }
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
    if (!campaign) {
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

  function handleEscape(event: KeyboardEvent) {
    if (event.key === "Escape" && overlayVisible) {
      closeRail();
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
    const goSubscription = subscribeToGo?.((command) => void dispatchGoCommand(command));
    const openSubscription = subscribeToOpenFolder?.(openFolder);
    const railSubscription = subscribeToToggleRail?.(toggleRail);
    const closeSubscription = subscribeToClose?.(() => void closeApp());

    const editorMenuSubscription = subscribeToEditorMenu?.((action) => {
      if (!readingDocument && !formatChoice && !overlayVisible && !review && !closeBlocked) {
        interruptReturn();
        editor?.runMenuAction(action);
      }
    });

    void restore();

    return () => {
      viewport.removeEventListener("change", adjust);
      window.removeEventListener("keydown", handleGoKey, true);
      void goSubscription?.then((unsubscribe) => unsubscribe());
      void openSubscription?.then((unsubscribe) => unsubscribe());
      void railSubscription?.then((unsubscribe) => unsubscribe());
      void closeSubscription?.then((unsubscribe) => unsubscribe());
      void editorMenuSubscription?.then((unsubscribe) => unsubscribe());
    };
  });
</script>

<svelte:window onkeydown={handleEscape} />

<div
  class="window"
  class:with-campaign={campaign}
  class:with-wide-rail={campaign && !compact && railOpen}
>
  {#if campaign}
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
    <div class="rail" class:overlay={overlayVisible} hidden={!railOpen}>
      <NotesRail
        id={railId}
        hidden={!railOpen}
        notes={campaign.notes}
        current={review?.conflict.path ?? formatChoice?.path ?? snapshot?.path}
        onSelect={openNote}
      />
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
                retainedReturnText = "";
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
      onbeforeinputcapture={bufferReturnInput}
      onkeydowncapture={handleReturnKey}
      oncompositionstartcapture={interruptReturn}
      onpointerdowncapture={interruptReturn}
      onpastecapture={interruptReturn}
      oncutcapture={interruptReturn}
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
          {@const context = { campaign, path: opened.snapshot.path }}
          {@const title = campaign.notes.find((note) => note.path === opened.snapshot.path)?.title}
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
                  onCompositionSettled={showDeferredConflict}
                  onGoState={(state) => {
                    if (opened === session) {
                      goState = state;
                    }
                  }}
                  canEdit={() =>
                    opened === session && !changingCampaign && !exiting && !review && !closeBlocked}
                />
              </div>
              {#if active && readingDocument && noteContext}
                <div class="note-preview">
                  <NoteReader {workspace} {context} document={readingDocument} />
                </div>
              {/if}
            </div>
          </div>
        {/each}
        {#if !session && !formatChoice}
          <div class="document">
            <p class="empty">
              {campaign.notes.length === 0 ? "No notes in this folder" : "Choose a note to edit."}
            </p>
          </div>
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
    {#if showGo && (goState?.target || returnSession)}
      <footer aria-label="Go shortcuts">
        {#if goState?.target}<span><kbd>{goModifier}↵</kbd> Follow</span>{/if}
        {#if returnSession}<span><kbd>{goModifier}⇧↵</kbd> Return</span>{/if}
      </footer>
    {/if}
  </div>
</div>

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
    display: grid;
    grid-area: rail;
    min-height: 0;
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
