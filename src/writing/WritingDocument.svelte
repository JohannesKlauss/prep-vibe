<script lang="ts">
  import { Tabs } from "bits-ui";
  import { SvelteMap } from "svelte/reactivity";
  import type { Snippet } from "svelte";
  import HeadlineIndicator from "./headlines/HeadlineIndicator.svelte";
  import NoteEditor from "./editor/NoteEditor.svelte";
  import FindInNote from "./editor/FindInNote.svelte";
  import NoteReader from "./reader/NoteReader.svelte";
  import NoteLinkPreview from "./navigation/NoteLinkPreview.svelte";
  import NoteParentByline from "../campaign/note-parents/NoteParentByline.svelte";
  import {
    canHaveParent,
    notePropertiesFromSnapshot,
    noteTypeLabel,
  } from "../campaign/notes/note-properties";
  import type { WritingScreenModel } from "./writing-screen.svelte";
  import type { NoteRename } from "./rename/note-rename.svelte";
  import RenameNoteTitle from "./rename/RenameNoteTitle.svelte";
  import PdfViewer from "./pdf-viewer/PdfViewer.svelte";
  import { initialPdfPosition } from "./pdf-viewer/pdf-position";

  const blockedEditMessages = {
    "parent-cycle": "That parent would create a cycle.",
    "parent-save-pending": "Save the other parent change before replaying this one.",
  };

  let {
    screen,
    rename,
    importPdf,
  }: { screen: WritingScreenModel; rename: NoteRename; importPdf: Snippet } = $props();

  let pane = $state<HTMLElement>();

  const readers = new SvelteMap<NonNullable<WritingScreenModel["session"]>, HTMLElement>();

  const {
    id,
    campaign,
    opening,
    folderError,
    goNavigation,
    linkedNote,
    openLinkedTab,
    openFolder,
    activeTab,
    tabs,
    tabSessions,
    editorSessions,
    session,
    editors,
    appendEdit,
    onCreateLinkedNote,
    canEditNote,
    canAnchorNote,
    embeds,
    updateReadingTask,
    emptyCampaign,
    commandModifier,
  } = $derived(screen);

  const activePdf = $derived(activeTab?.document.kind === "pdf" ? activeTab : undefined);

  export function revealTitle() {
    if (!session) return;
    const reader = readers.get(session);

    if (reader) reader.scrollTop = 0;
    else editors.get(session)?.scrollToPassage(0);

    pane?.querySelector<HTMLInputElement>("[data-note-title-input]:not([inert] *)")?.focus();
  }
</script>

<main
  bind:this={
    () => pane ?? null,
    (element) => {
      pane = element ?? undefined;
      if (element) screen.documentPane = element;
    }
  }
  tabindex="-1"
  aria-label="Campaign document"
  onbeforeinputcapture={(event) => {
    if (!activePdf && !(event.target instanceof HTMLInputElement)) {
      goNavigation.bufferReturnInput(event);
    }
  }}
  onkeydowncapture={(event) => {
    if (!activePdf && !(event.target instanceof HTMLInputElement))
      goNavigation.handleReturnKey(event);
  }}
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
    </div>
  {:else}
    {#each tabs as tab (tab.id)}
      {#if tab.id !== activePdf?.id && (tab.document.kind !== "note" || !tabSessions.find(tab.document.path))}
        <Tabs.Content id={`${id}-panel-${tab.id}`} value={tab.id} hidden />
      {/if}
    {/each}
    {#if activePdf?.document.kind === "pdf"}
      {@const tab = activePdf}
      {@const name = activePdf.document.name}
      {@const target = { workspace: campaign.workspace, name }}
      <Tabs.Content class="pdf-panel" id={`${id}-panel-${tab.id}`} value={tab.id}>
        {#key target.workspace}
          {#key name}
            <PdfViewer
              {name}
              read={() => screen.workspace().readPdf(target)}
              position={screen.pdfPosition ?? initialPdfPosition}
              onPosition={(position) => screen.setPdfPosition(tab, position)}
            />
          {/key}
        {/key}
      </Tabs.Content>
    {/if}
    {#each editorSessions as opened (opened)}
      {@const active = opened === session}
      {@const tab = tabs.find(
        (item) => item.document.kind === "note" && item.document.path === opened.snapshot.path,
      )}
      {@const reading = opened.view.reading}
      {@const title = campaign.notes.find((note) => note.path === opened.snapshot.path)?.title}
      {@const context = { campaign, path: opened.snapshot.path, title }}
      {@const noteType = notePropertiesFromSnapshot(opened.snapshot).type}
      {@const typeLabel = noteTypeLabel(noteType)}
      {@const description = tab && typeLabel ? `${id}-note-type-${tab.id}` : undefined}
      <Tabs.Content
        id={tab ? `${id}-panel-${tab.id}` : undefined}
        value={tab?.id ?? opened.snapshot.path}
      >
        {#snippet child({ props })}
          <div
            {...props}
            class="editor-session"
            class:parked={!active}
            inert={!active}
            hidden={undefined}
            role={tab ? "tabpanel" : undefined}
            tabindex="-1"
            aria-describedby={description}
          >
            <div
              class="note-body"
              data-note-type={typeLabel}
              style:--note-type-label={typeLabel && JSON.stringify(typeLabel)}
            >
              {#if description}
                <span id={description} hidden>Note type: {typeLabel}</span>
              {/if}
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
                  {rename}
                  noteParent={canHaveParent(noteType) ? screen : undefined}
                  onPropertiesChange={(properties) =>
                    screen.reconcileEditorProperties(opened, properties)}
                  onEdit={(step, status) => appendEdit(opened, step, status)}
                  nextActionOrder={screen.restoration.nextActionOrder}
                  onCreate={onCreateLinkedNote}
                  parentHistoryBlock={(properties) =>
                    screen.parentHistoryBlock(opened.snapshot.path, properties)}
                  onBlockedEdit={(reason) => {
                    if (reason) screen.blockedMessage = blockedEditMessages[reason];
                  }}
                  onAnchorMessage={(message) => {
                    screen.blockedMessage = message;
                  }}
                  onGoState={(state) => {
                    if (opened === session) {
                      screen.goState = state;
                    }
                  }}
                  canEdit={() => canEditNote(opened)}
                  canAnchor={() => canAnchorNote(opened)}
                  {embeds}
                />
              </div>
              {#snippet noteParent()}
                <NoteParentByline child={opened.snapshot.path} {screen} />
              {/snippet}
              {#snippet titleControl()}
                <RenameNoteTitle path={opened.snapshot.path} {rename} />
              {/snippet}
              {#if reading}
                <div
                  class="note-preview"
                  tabindex="-1"
                  bind:this={
                    () => readers.get(opened),
                    (element) => {
                      if (element) readers.set(opened, element);
                      else readers.delete(opened);
                    }
                  }
                >
                  <NoteReader
                    workspace={screen.workspace()}
                    {embeds}
                    {context}
                    document={reading}
                    jumpFrom={active ? screen.readingJump(opened) : undefined}
                    onJump={() => screen.finishReadingJump(opened)}
                    {titleControl}
                    noteParent={canHaveParent(noteType) ? noteParent : undefined}
                    canToggleTasks={canEditNote(opened)}
                    toggleTask={(from) => updateReadingTask(opened, from)}
                  />
                </div>
              {/if}
            </div>
            {#if active}
              {@const find = editors.get(opened)?.findInNote()}
              {#if find?.results && !reading && screen.canFind()}
                <FindInNote {find} />
              {/if}
              {#key reading}
                <NoteLinkPreview {pane} {context} read={embeds.read} />
              {/key}
              <HeadlineIndicator
                watchEditor={reading ? undefined : editors.get(opened)?.headlineObserver()}
                reader={reading ? readers.get(opened) : undefined}
              />
            {/if}
          </div>
        {/snippet}
      </Tabs.Content>
    {/each}
    {#if !session && !activePdf}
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
          {@render importPdf()}
        </section>
      {:else}
        <div class="document">
          <p class="empty">
            {campaign.pdfs.length ? "Choose a note or PDF." : "Choose a note to edit."}
          </p>
        </div>
      {/if}
    {/if}
  {/if}
</main>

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

  main :global(.pdf-panel) {
    height: 100%;
    min-height: 0;
  }

  main :global([data-note-missing]) {
    color: var(--danger);
    text-decoration-style: dashed;
  }

  main :global(.note-link[aria-describedby]) {
    background: var(--selection);
    border-radius: 3px;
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

  .document {
    margin-inline: auto;
    max-width: calc(620px + 2 * var(--editor-gutter));
    padding-inline: var(--editor-gutter);
    width: 100%;
  }

  .document {
    padding-block: var(--editor-top) 48px;
  }

  h1 {
    font: 500 var(--title-size)/1.17 var(--title-family);
    letter-spacing: -0.032em;
  }

  .editor-session {
    --sticky-heading-height: 24px;
    --note-intro-space: var(--editor-top);
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
  }

  @media (width <= 520px) {
    .editor-session:has(> :global(.headline-navigation)) {
      --editor-gutter: 30px;
    }
  }

  .editor-session.parked {
    inset: 0;
    position: absolute;
    visibility: hidden;
  }

  .note-body {
    --editor-top: calc(var(--note-intro-space) - var(--sticky-heading-height));
    border-block-start: var(--sticky-heading-height) solid transparent;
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
    /* Keep scrollIntoView alignment inside the viewport after fractional-pixel rounding. */
    scroll-padding-block-start: 1px;
  }

  .note-preview:focus {
    outline: none;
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

  .empty-campaign :global(.empty-pdf-import) {
    margin-top: 12px;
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
</style>
