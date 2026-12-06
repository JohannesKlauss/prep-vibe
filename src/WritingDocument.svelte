<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import HeadlineIndicator from "./HeadlineIndicator.svelte";
  import WritingUpdateControls from "./WritingUpdateControls.svelte";
  import NoteEditor from "./NoteEditor.svelte";
  import NoteReader from "./NoteReader.svelte";
  import RoomParentByline from "./RoomParentByline.svelte";
  import { notePropertiesFromSnapshot, noteTypeLabel } from "./note-properties";
  import type { WritingScreenModel } from "./writing-screen.svelte";

  let { screen }: { screen: WritingScreenModel } = $props();

  const readers = new SvelteMap<NonNullable<WritingScreenModel["session"]>, HTMLElement>();

  const {
    id,
    campaign,
    opening,
    folderError,
    updates,
    goNavigation,
    linkedNote,
    openLinkedTab,
    openFolder,
    formatChoice,
    importError,
    closing,
    settlingTab,
    chooseFormat,
    tabs,
    tabSessions,
    editorSessions,
    session,
    editors,
    appendEdit,
    onCreateLinkedNote,
    showDeferredConflict,
    canEditNote,
    canAnchorNote,
    embeds,
    updateReadingTask,
    emptyCampaign,
    commandModifier,
    toggleReading,
  } = $derived(screen);
</script>

<main
  bind:this={
    () => null,
    (element) => {
      if (element) screen.documentPane = element;
    }
  }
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
      {#if updates.offer && updates.open}
        <WritingUpdateControls {updates} />
      {/if}
    </div>
  {:else}
    {#if formatChoice}
      <section class="document" aria-labelledby={`${id}-note-format`}>
        <h1
          id={`${id}-note-format`}
          bind:this={() => null, (element) => (screen.formatHeading = element ?? undefined)}
          tabindex="-1"
        >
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
      {@const noteType = notePropertiesFromSnapshot(opened.snapshot).type}
      {@const typeLabel = noteTypeLabel(noteType)}
      {@const description = tab && typeLabel ? `${id}-note-type-${tab.id}` : undefined}
      <div
        class="editor-session"
        class:parked={!active}
        inert={!active}
        id={tab ? `${id}-panel-${tab.id}` : undefined}
        role={tab ? "tabpanel" : undefined}
        aria-labelledby={tab ? `${id}-tab-${tab.id}` : undefined}
        aria-describedby={description}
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
              {title}
              roomParent={noteType === "room" ? screen : undefined}
              onPropertiesChange={(properties) =>
                screen.reconcileProperties(opened.snapshot.path, properties)}
              onEdit={(step, status) => appendEdit(opened, step, status)}
              onCreate={onCreateLinkedNote}
              onBlockedEdit={() => {
                screen.blockedMessage =
                  "This edit would change hidden metadata. Edit that text in the Markdown file.";
              }}
              onAnchorMessage={(message) => {
                screen.blockedMessage = message;
              }}
              onCompositionSettled={showDeferredConflict}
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
          {#snippet roomParent()}
            <RoomParentByline room={opened.snapshot.path} {screen} />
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
                jumpFrom={active ? opened.view.searchJump?.fromUtf16 : undefined}
                onJump={() => (opened.view.searchJump = undefined)}
                roomParent={noteType === "room" ? roomParent : undefined}
                typed={typeLabel !== undefined}
                canToggleTasks={canEditNote(opened)}
                toggleTask={(from) => updateReadingTask(opened, from)}
              />
            </div>
          {/if}
        </div>
        {#if active}
          <HeadlineIndicator
            watchEditor={reading ? undefined : editors.get(opened)?.headlineObserver()}
            reader={reading ? readers.get(opened) : undefined}
          />
        {/if}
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

  .import-notices {
    padding-block: 12px;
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
</style>
