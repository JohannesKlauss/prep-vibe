<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Option } from "byenull";
  import { onMount, tick } from "svelte";
  import DraftDialogs from "./DraftDialogs.svelte";
  import NoteEditor from "./NoteEditor.svelte";
  import NoteReader from "./NoteReader.svelte";
  import type { EditorMenuAction } from "./editor-menu";
  import { NoteDraft, type DraftStatus } from "./draft";
  import { planGeneralNote, type ActiveQuery } from "./general-note";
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
    type DraftChanges,
    type EditStep,
    type NotePath,
    type WorkspaceError,
    type Snapshot,
  } from "./campaign-workspace";

  type Subscribe = (openFolder: () => void) => Promise<() => void>;

  type ConflictReview = { conflict: Conflict; origin: "live" | "recovered" } & (
    | { kind: "ready"; error?: string }
    | { kind: "choosing" }
  );

  type Props = {
    workspace: CampaignWorkspace;
    subscribeToOpenFolder?: Subscribe;
    subscribeToToggleRail?: Subscribe;
    subscribeToClose?: Subscribe;
    subscribeToEditorMenu?: (run: (action: EditorMenuAction) => void) => Promise<() => void>;
    requestExit?: (discard?: Pick<DraftChanges, "workspace" | "path">) => Promise<void>;
  };

  let {
    workspace,
    subscribeToOpenFolder,
    subscribeToToggleRail,
    subscribeToClose,
    subscribeToEditorMenu,
    requestExit,
  }: Props = $props();

  const id = $props.id();
  const railId = `${id}-notes`;
  const viewport = window.matchMedia("(width < 840px)");

  let compact = $state(viewport.matches);
  let railOpen = $state(!viewport.matches);
  let campaign = $state<Campaign>();
  let snapshot = $state<Snapshot>();
  let readingDocument = $state.raw<ReturnType<NoteEditor["readDocument"]>>();
  let formatChoice = $state<Snapshot>();
  let importError = $state("");
  let importNotices = $state<readonly string[]>([]);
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
  let editor = $state<NoteEditor>();
  let draft: NoteDraft | undefined;
  let noteRequest = 0;
  let railToggle = $state<HTMLButtonElement>();
  let documentPane: HTMLElement;

  const overlayVisible = $derived(compact && railOpen);

  const noteContext = $derived(
    campaign && snapshot ? { campaign, path: snapshot.path } : undefined,
  );

  const title = $derived(campaign?.notes.find((note) => note.path === snapshot?.path)?.title);

  function setCampaign(opened: Campaign) {
    noteRequest += 1;
    campaign = opened;
    snapshot = undefined;
    readingDocument = undefined;
    formatChoice = undefined;
    importError = "";
    importNotices = [];
    draft = undefined;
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

  function appendEdit(step: EditStep) {
    blockedMessage = "";
    draft?.append(step);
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

  function errorMessage(error: WorkspaceError) {
    switch (error.kind) {
      case "conflict":
        return "This note changed outside Prep Vibe.";
      case "path-taken":
        return `“${error.path}” already exists. Edit the title to try again.`;
      default:
        return error.message;
    }
  }

  async function onCreateGeneralNote(query: ActiveQuery, markdownLf: string) {
    if (!draft || !campaign || !snapshot || opening || closing || review || closeBlocked) {
      return;
    }

    createError = "";
    const plan = planGeneralNote({ path: snapshot.path, markdownLf }, query, campaign.notes);

    if (Result.isFailure(plan)) {
      switch (plan.error) {
        case "path-taken":
          createError = `“Notes/${query.title.trim()}.md” already exists. Edit the title to try again.`;
          break;
        case "invalid-title":
          createError = "Use a visible note title without slashes or control characters.";
          break;
        case "invalid-query-range":
          createError = "The query changed. Type @ again to create a note.";
          break;
      }

      return;
    }

    const result = await draft.createAndLink(plan.value);

    if (Result.isFailure(result)) {
      if (result.error.kind !== "conflict") {
        createError = errorMessage(result.error);
      }

      return;
    }

    campaign = {
      ...campaign,
      notes: [...campaign.notes, { path: result.value.path, title: plan.value.title }],
    };
    blockedMessage = "";
    recoveryWarning = "";

    return { plan: plan.value, context: { campaign, path: snapshot.path } };
  }

  function showDeferredConflict() {
    if (deferredConflict && !editor?.isComposing()) {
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
    if (!draft || savingAgain || closing || closeBlocked) {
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
          snapshot = undefined;
          draft = undefined;
          readingDocument = undefined;
        }
      } else if (resolution.choice === "prep-vibe" && origin === "live" && draft) {
        draft.accept(accepted.revision);
        readingDocument = undefined;
      } else if (detectNoteFormat(accepted.markdownLf) === "marked-pfm") {
        mountSnapshot(accepted, "pfm");
      } else {
        draft = undefined;
        snapshot = undefined;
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
    if (opening || closing || choosing || !requestExit || (closeBlocked && !discard)) {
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
    if (opening || closing || review || closeBlocked) {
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

    draft = new NoteDraft(
      workspace,
      campaign.workspace,
      opened.path,
      opened.revision,
      handleSaveStatus,
      prepared.value.preparation,
    );
    snapshot = prepared.value.snapshot;
    readingDocument = undefined;
    formatChoice = undefined;
    importError = "";
    importNotices = prepared.value.notices;
    recoveryWarning = "";
    createError = "";

    return true;
  }

  async function toggleReading() {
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
    if (!campaign || opening || closing || review || closeBlocked) {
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
        noteError = "";
        blockedMessage = "";
        const opened = outcome.value;

        if (opened.kind === "needs-review") {
          formatChoice = undefined;
          review = { kind: "ready", conflict: opened.conflict, origin: "recovered" };
        } else if (detectNoteFormat(opened.snapshot.markdownLf) === "marked-pfm") {
          mountSnapshot(opened.snapshot, "pfm");
        } else {
          formatChoice = opened.snapshot;
          importError = "";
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
    const openSubscription = subscribeToOpenFolder?.(openFolder);
    const railSubscription = subscribeToToggleRail?.(toggleRail);
    const closeSubscription = subscribeToClose?.(() => void closeApp());

    const editorMenuSubscription = subscribeToEditorMenu?.((action) => {
      if (!readingDocument && !formatChoice && !overlayVisible && !review && !closeBlocked) {
        editor?.runMenuAction(action);
      }
    });

    void restore();

    return () => {
      viewport.removeEventListener("change", adjust);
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
    {#if campaign && (folderError || noteError || blockedMessage)}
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
        {#if blockedMessage}
          <p class="notice" role="status">{blockedMessage}</p>
        {/if}
      </div>
    {/if}
    <main bind:this={documentPane} tabindex="-1" aria-label="Campaign document">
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
        {#if snapshot && noteContext}
          <div class="editor-session" hidden={!!formatChoice}>
            <div class="note-actions">
              <button type="button" onclick={toggleReading}
                >{readingDocument ? "Edit" : "Read"}</button
              >
            </div>
            {#if importNotices.length}
              <details class="document import-notices">
                <summary>Import notes</summary>
                <ul>
                  {#each importNotices as notice}
                    <li>{notice}</li>
                  {/each}
                </ul>
              </details>
            {/if}
            <div class="note-body">
              <div class="note-content" inert={!!readingDocument}>
                {#key snapshot}
                  <NoteEditor
                    bind:this={editor}
                    {snapshot}
                    context={noteContext}
                    {title}
                    onEdit={appendEdit}
                    onCreate={onCreateGeneralNote}
                    onBlockedEdit={() => {
                      blockedMessage =
                        "This edit would change hidden metadata. Edit that text in the Markdown file.";
                    }}
                    onCompositionSettled={showDeferredConflict}
                    canEdit={() => !changingCampaign && !exiting && !review && !closeBlocked}
                  />
                {/key}
              </div>
              {#if readingDocument}
                <div class="note-preview">
                  <NoteReader {workspace} context={noteContext} document={readingDocument} />
                </div>
              {/if}
            </div>
          </div>
        {:else if !formatChoice}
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
  }

  main {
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
