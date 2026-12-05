<script lang="ts">
  import NoteEditor from "./NoteEditor.svelte";
  import NoteReader from "./NoteReader.svelte";
  import UpdateControls from "./UpdateControls.svelte";
  import type { appUpdateControls } from "./app-update-controls.svelte";
  import type { campaignBrowser } from "./campaign-browser.svelte";
  import type { CampaignWorkspace, EditStep } from "./campaign-workspace";
  import type { EditingSession, editingSession } from "./editing-session.svelte";
  import type { NoteFormat } from "./note-import";
  import type { writingGo } from "./writing-go.svelte";
  import type { writingDraftActions } from "./writing-draft-actions.svelte";

  type Props = {
    workspace: CampaignWorkspace;
    browser: ReturnType<typeof campaignBrowser>;
    updates: ReturnType<typeof appUpdateControls>;
    noteOpening: ReturnType<typeof editingSession>;
    draftActions: ReturnType<typeof writingDraftActions>;
    go: ReturnType<typeof writingGo>;
    readingDocument: ReturnType<NoteEditor["readDocument"]> | undefined;
    noteError: string;
    blockedMessage: string;
    recoveryWarning: string;
    saveError: string;
    closing: boolean;
    onEdit: (step: EditStep, status: "pending" | "saved") => void;
    onBlockedEdit: () => void;
    onCompositionSettled: () => void;
    canEdit: (session: EditingSession) => boolean;
    onChooseFormat: (format: NoteFormat) => Promise<void>;
    onToggleReading: () => Promise<void>;
    onDismissRetainedText: () => void;
  };

  let {
    workspace,
    browser,
    updates,
    noteOpening,
    draftActions,
    go,
    readingDocument,
    noteError,
    blockedMessage,
    recoveryWarning,
    saveError,
    closing,
    onEdit,
    onBlockedEdit,
    onCompositionSettled,
    canEdit,
    onChooseFormat,
    onToggleReading,
    onDismissRetainedText,
  }: Props = $props();

  const id = $props.id();
  const campaign = $derived(browser.campaign);
  const opening = $derived(browser.opening);
  const folderError = $derived(browser.folderError);
  const session = $derived(noteOpening.session);
  const formatChoice = $derived(noteOpening.formatChoice);
  const importError = $derived(noteOpening.importError);
  const createError = $derived(draftActions.createError);
  const savingAgain = $derived(draftActions.savingAgain);
  let documentPane: HTMLElement;
  let formatHeading = $state<HTMLHeadingElement>();

  export function focus(options?: FocusOptions) {
    documentPane.focus(options);
  }

  export function focusFormat() {
    formatHeading?.focus();
  }
</script>

{#if updates.checkFeedback}
  <div class="update-status">
    <UpdateControls
      open
      stage="available"
      feedback={updates.checkFeedback}
      activate={updates.activate}
      check={() => void updates.check("menu")}
      install={() => undefined}
      dismiss={updates.dismissCheckStatus}
    />
  </div>
{/if}
{#if campaign && (folderError || noteError || blockedMessage || go.retainedText)}
  <div class="notices">
    {#if folderError}
      <div class="notice">
        <p role="alert">{folderError}</p>
        <button type="button" aria-disabled={opening} onclick={browser.openFolder}
          >Choose Folder…</button
        >
      </div>
    {/if}
    {#if noteError}
      <p class="notice" role="alert">{noteError}</p>
    {/if}
    {#if go.retainedText}
      <div class="notice">
        <label>
          Copy the typing from Return
          <textarea readonly value={go.retainedText}></textarea>
        </label>
        <button type="button" onclick={onDismissRetainedText}>Dismiss</button>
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
  onbeforeinputcapture={go.navigation.bufferReturnInput}
  onkeydowncapture={go.navigation.handleReturnKey}
  oncompositionstartcapture={go.navigation.interruptReturn}
  onpointerdowncapture={go.navigation.interruptReturn}
  onpastecapture={go.navigation.interruptReturn}
  oncutcapture={go.navigation.interruptReturn}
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
      <button class="primary" type="button" aria-disabled={opening} onclick={browser.openFolder}>
        {folderError ? "Choose Folder…" : "Open Campaign Folder…"}
      </button>
      {#if updates.offer && updates.open}
        <UpdateControls
          offer={updates.offer}
          stage={updates.stage}
          feedback={updates.feedback}
          open={updates.open}
          activate={updates.activate}
          check={() => void updates.check("menu")}
          install={updates.install}
          dismiss={updates.dismiss}
        />
      {/if}
    </div>
  {:else}
    {#if formatChoice}
      <section class="document" aria-labelledby={`${id}-note-format`}>
        <h1 id={`${id}-note-format`} bind:this={formatHeading} tabindex="-1">Choose note format</h1>
        <p>{campaign.notes.find((note) => note.path === formatChoice?.path)?.title}</p>
        {#if importError}
          <p role="alert">{importError}</p>
        {/if}
        <button type="button" disabled={opening || closing} onclick={() => onChooseFormat("pfm")}>
          Open as PFM
        </button>
        <button
          type="button"
          disabled={opening || closing}
          onclick={() => onChooseFormat("obsidian")}
        >
          Import Obsidian Markdown
        </button>
      </section>
    {/if}
    {#each go.sessions as opened (opened)}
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
          <button type="button" onclick={onToggleReading}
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
                () => go.editorFor(opened), (instance) => go.attachEditor(opened, instance)
              }
              snapshot={opened.snapshot}
              {context}
              {title}
              {onEdit}
              onCreate={draftActions.createAndLink}
              {onBlockedEdit}
              {onCompositionSettled}
              onGoState={(state) => go.updateEditorState(opened, state)}
              canEdit={() => canEdit(opened)}
            />
          </div>
          {#if active && readingDocument}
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
      <button type="button" aria-disabled={savingAgain || closing} onclick={draftActions.retrySave}
        >Retry</button
      >
    </div>
  </div>
{/if}
{#if go.showFollow || go.showReturn}
  <footer aria-label="Go shortcuts">
    {#if go.showFollow}<span><kbd>{go.modifier}↵</kbd> Follow</span>{/if}
    {#if go.showReturn}<span><kbd>{go.modifier}⇧↵</kbd> Return</span>{/if}
  </footer>
{/if}

<style>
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

  .update-status {
    position: absolute;
    inset: auto var(--footer-inset) 40px auto;
    z-index: 1;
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
</style>
