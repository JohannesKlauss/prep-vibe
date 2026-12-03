<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Option } from "byenull";
  import { onMount, tick } from "svelte";
  import NotesRail from "./NotesRail.svelte";
  import {
    chooseCampaign,
    restoreLastCampaign,
    selectNote,
    type Campaign,
    type CampaignWorkspace,
    type NotePath,
    type OpenError,
    type Snapshot,
  } from "./campaign-workspace";
  import { leadingTitle, renderNote } from "./note-document";

  type Subscribe = (openFolder: () => void) => Promise<() => void>;

  type Props = {
    workspace: CampaignWorkspace;
    subscribeToOpenFolder?: Subscribe;
    subscribeToToggleRail?: Subscribe;
  };

  let { workspace, subscribeToOpenFolder, subscribeToToggleRail }: Props = $props();
  const id = $props.id();
  const railId = `${id}-notes`;
  const viewport = window.matchMedia("(width < 840px)");

  let compact = $state(viewport.matches);
  let railOpen = $state(!viewport.matches);
  let campaign = $state<Campaign>();
  let snapshot = $state<Snapshot>();
  let opening = $state(true);
  let folderError = $state<OpenError>();
  let noteError = $state<OpenError>();
  let noteRequest = 0;
  let railToggle = $state<HTMLButtonElement>();
  let documentPane: HTMLElement;

  const overlayVisible = $derived(compact && railOpen);
  const title = $derived(campaign?.notes.find((note) => note.path === snapshot?.path)?.title);
  const lead = $derived(snapshot ? leadingTitle(snapshot.markdownLf) : undefined);
  const formatted = $derived(snapshot ? renderNote(snapshot.markdownLf) : "");

  function setCampaign(opened: Campaign) {
    noteRequest += 1;
    campaign = opened;
    snapshot = undefined;
    noteError = undefined;
    railOpen = !compact;
  }

  async function restore() {
    const outcome = await restoreLastCampaign(workspace);

    if (Result.isFailure(outcome)) {
      folderError = outcome.error;
    } else if (Option.isSome(outcome.value)) {
      setCampaign(outcome.value.value);
    }

    opening = false;
  }

  async function openFolder() {
    if (opening) {
      return;
    }

    const focused = document.activeElement;
    opening = true;
    const outcome = await chooseCampaign(workspace);
    opening = false;

    if (Result.isFailure(outcome)) {
      folderError = outcome.error;

      if (overlayVisible) {
        closeRail();

        return;
      }
    } else if (Option.isSome(outcome.value)) {
      folderError = undefined;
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

  async function openNote(path: NotePath) {
    if (!campaign) {
      return;
    }

    noteRequest += 1;
    const request = noteRequest;
    const outcome = await selectNote(workspace, campaign, path);

    if (request !== noteRequest) {
      return;
    }

    noteError = Result.isFailure(outcome) ? outcome.error : undefined;

    if (Result.isSuccess(outcome)) {
      snapshot = outcome.value;
    }

    const wasOverlay = overlayVisible;

    if (wasOverlay) {
      railOpen = false;
    }

    await tick();

    if (Result.isSuccess(outcome)) {
      documentPane.scrollTop = 0;
    }

    if (wasOverlay) {
      documentPane.focus({ preventScroll: true });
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
    void restore();

    return () => {
      viewport.removeEventListener("change", adjust);
      void openSubscription?.then((unsubscribe) => unsubscribe());
      void railSubscription?.then((unsubscribe) => unsubscribe());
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
        current={snapshot?.path}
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
    {#if campaign && (folderError || noteError)}
      <div class="notices">
        {#if folderError}
          <div class="notice">
            <p role="alert">{folderError.message}</p>
            <button type="button" aria-disabled={opening} onclick={openFolder}
              >Choose Folder…</button
            >
          </div>
        {/if}
        {#if noteError}
          <p class="notice" role="alert">{noteError.message}</p>
        {/if}
      </div>
    {/if}
    <main bind:this={documentPane} tabindex="-1" aria-label="Campaign document">
      {#if !campaign}
        <div class="start">
          <h1>Prep Vibe</h1>
          {#if folderError}
            <p role="alert">{folderError.message}</p>
          {/if}
          {#if opening}
            <p role="status">Opening campaign…</p>
          {/if}
          <button class="primary" type="button" aria-disabled={opening} onclick={openFolder}>
            {folderError ? "Choose Folder…" : "Open Campaign Folder…"}
          </button>
        </div>
      {:else}
        <div class="document">
          {#if snapshot}
            <article aria-label={title}>
              {#if !lead}<h1>{title}</h1>{/if}
              <!-- MarkdownIt escapes raw HTML and renders links and images as text. -->
              {@html formatted}
            </article>
          {:else}
            <p class="empty">
              {campaign.notes.length === 0 ? "No notes in this folder" : "Choose a note to read."}
            </p>
          {/if}
        </div>
      {/if}
    </main>
  </div>
</div>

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

  article {
    font: 18px/1.57 var(--prose-family);
    overflow-wrap: anywhere;
  }

  h1,
  article :global(h1),
  article :global(:is(h2, h3, h4, h5, h6):first-child) {
    font: 500 var(--title-size)/1.17 var(--title-family);
    letter-spacing: -0.032em;
  }

  article :global(:first-child) {
    margin-top: 0;
  }

  article :global(:is(h2, h3, h4, h5, h6):not(:first-child)) {
    font-family: var(--chrome-family);
    font-size: 18px;
    line-height: 1.35;
    margin-block: 1.55em 0.4em;
  }

  article :global(p) {
    margin: 0 0 0.9em;
  }

  article :global(:is(ul, ol)) {
    padding-inline-start: 1.4em;
  }

  article :global(blockquote) {
    border-inline-start: 2px solid var(--divider);
    margin-inline: 0;
    padding-inline-start: 1em;
  }

  article :global(code) {
    background: var(--hover);
    border-radius: 4px;
    font: 0.78em var(--source-family);
    padding: 0.1em 0.3em;
  }

  article :global(pre) {
    overflow: auto;
  }

  article :global(.note-link) {
    color: var(--accent);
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
