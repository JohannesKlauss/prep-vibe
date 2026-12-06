<script lang="ts">
  import WritingUpdateControls from "./WritingUpdateControls.svelte";
  import UpdateControls from "./UpdateControls.svelte";
  import type { WritingScreenModel } from "./writing-screen.svelte";

  let { screen, beforeDocument = false }: { screen: WritingScreenModel; beforeDocument?: boolean } =
    $props();

  const {
    updates,
    emptyCampaign,
    campaign,
    folderError,
    noteError,
    blockedMessage,
    retainedReturnText,
    tabFailure,
    blockedUpdate,
    settlingTab,
    opening,
    closing,
    openFolder,
    openNote,
    goNavigation,
    recoveryWarning,
    createError,
    saveError,
    snapshot,
    savingAgain,
    retrySave,
    parentRoom,
    showGo,
    goState,
    goView,
    commandModifier,
  } = $derived(screen);
</script>

{#if beforeDocument}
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
  {:else if emptyCampaign && updates.offer}
    <div class="update-status empty-update">
      <WritingUpdateControls {updates} inRail />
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
          <button type="button" disabled={settlingTab || opening || closing} onclick={failure.retry}
            >Retry</button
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
              screen.blockedMessage = "";
            }}>Dismiss</button
          >
        </div>
      {/if}
      {#if blockedMessage}
        <p class="notice" role="status">{blockedMessage}</p>
      {/if}
    </div>
  {/if}
{:else}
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
  {#if parentRoom}
    <footer aria-label="Parent location shortcuts"><span><kbd>Esc</kbd> Cancel</span></footer>
  {:else if showGo && (goState?.target || goView.canReturn)}
    <footer aria-label="Go shortcuts">
      {#if goState?.target}<span><kbd>{commandModifier}↵</kbd> Follow</span>{/if}
      {#if goView.canReturn}<span><kbd>{commandModifier}⇧↵</kbd> Return</span>{/if}
    </footer>
  {/if}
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

  .empty-update {
    width: min(var(--rail-width), calc(100% - 2 * var(--footer-inset)));
  }

  .notices {
    margin-inline: auto;
    max-width: calc(620px + 2 * var(--editor-gutter));
    padding-inline: var(--editor-gutter);
    width: 100%;
  }

  .notices {
    margin-inline: auto;
    max-width: calc(620px + 2 * var(--editor-gutter));
    padding-inline: var(--editor-gutter);
    width: 100%;
  }

  .notices {
    display: grid;
    gap: 8px;
    padding-block-start: 12px;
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

  .save-notice {
    padding-block: 0 12px;
  }

  .save-notice:last-of-type {
    padding-block-end: 32px;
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
