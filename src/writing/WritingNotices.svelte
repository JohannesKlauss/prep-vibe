<script lang="ts">
  import { parentTypeFor } from "../campaign/notes/note-properties";
  import type { WritingScreenModel } from "./writing-screen.svelte";
  import type { NoteRename } from "./rename/note-rename.svelte";

  let {
    screen,
    rename,
    beforeDocument = false,
  }: { screen: WritingScreenModel; rename?: NoteRename; beforeDocument?: boolean } = $props();

  const {
    updates,
    campaign,
    folderError,
    noteError,
    sourceNotice,
    blockedMessage,
    retainedReturnText,
    tabFailure,
    tabWarnings,
    blockedUpdate,
    settlingTab,
    opening,
    closing,
    openFolder,
    openNote,
    goNavigation,
    recoveryWarning,
    cleanupWarnings,
    createError,
    saveError,
    snapshot,
    savingAgain,
    canRetrySave,
    retrySave,
    choosingParentFor,
    showGo,
    goState,
    goView,
    commandModifier,
  } = $derived(screen);
</script>

{#if beforeDocument}
  {#if updates.checkFeedback || updates.feedback}
    <div class="notices update-notice">
      {#if updates.checkFeedback}
        <div class="notice">
          <p role="status">{updates.checkFeedback.message}</p>
          {#if updates.checkFeedback.action === "check"}
            <button type="button" onclick={() => void updates.check("menu")}>Check Again</button>
          {/if}
          <button type="button" onclick={updates.dismissCheckStatus}>Close</button>
        </div>
      {/if}
      {#if updates.feedback}
        <p class="notice" role="status">{updates.feedback.message}</p>
      {/if}
    </div>
  {/if}
  {#if campaign?.deletionRecovery?.length || campaign?.deletionRecoveryWarning}
    <div class="notices">
      {#if campaign.deletionRecovery?.length}
        <p class="notice" role="alert">
          Prep Vibe couldn’t verify the Trash move. Check these notes in Finder or Trash.
          {campaign.deletionRecovery.join(", ")}
        </p>
      {/if}
      {#if campaign.deletionRecoveryWarning}
        <p class="notice" role="alert">{campaign.deletionRecoveryWarning}</p>
      {/if}
    </div>
  {/if}
  {#if campaign && (folderError || noteError || sourceNotice || blockedMessage || retainedReturnText || tabWarnings.length || blockedUpdate)}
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
      {#if sourceNotice}
        <p class="notice" role="status">{sourceNotice}</p>
      {/if}
      {#each tabWarnings as warning (warning.path)}
        {@const title =
          campaign.notes.find((note) => note.path === warning.path)?.title ?? warning.path}
        <div class="notice">
          <p role="alert">Couldn’t save or recover “{title}”. Its tab is still open.</p>
          {#if warning.retry}
            <button
              type="button"
              disabled={settlingTab || opening || closing}
              onclick={warning.retry}>Retry</button
            >
          {/if}
        </div>
      {/each}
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
  {#if recoveryWarning || cleanupWarnings.size}
    <div class="notices save-notice">
      {#if recoveryWarning}
        <p class="notice" role="status">{recoveryWarning}</p>
      {/if}
      {#each cleanupWarnings as [path, warning] (path)}
        <p class="notice" role="status">{path}. {warning}</p>
      {/each}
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
        {#if canRetrySave}
          <button type="button" aria-disabled={savingAgain || closing} onclick={retrySave}
            >Retry</button
          >
        {/if}
      </div>
    </div>
  {/if}
  {#if choosingParentFor}
    {@const parentType = parentTypeFor(
      screen.noteHierarchy.noteAt(choosingParentFor)?.properties.type,
    )}
    <footer aria-label={parentType ? `Parent ${parentType} shortcuts` : "Parent shortcuts"}>
      <span><kbd>Esc</kbd> Cancel</span>
    </footer>
  {:else if campaign}
    <footer aria-label="Active shortcuts">
      {#if rename?.draft?.surface === "inline"}
        {#if rename.submitting}
          <span role="status">Renaming…</span>
        {:else}
          <span><kbd>Enter</kbd> {rename.locked ? "Retry Rename" : "Rename"}</span>
          {#if !rename.locked}<span><kbd>Esc</kbd> Revert</span>{/if}
        {/if}
      {:else}
        {#if screen.input.canFind()}
          <button type="button" onclick={screen.input.findInNote}>
            <kbd>{commandModifier}F</kbd> Find in Note
          </button>
        {/if}
        <span><kbd>{commandModifier}P</kbd> Command Palette</span>
        <span><kbd>{commandModifier}O</kbd> Search Notes</span>
        {#if snapshot}<span><kbd>Fn+F6</kbd> Rename Note</span>{/if}
        {#if showGo && goState?.target}<span><kbd>{commandModifier}↵</kbd> Follow</span>{/if}
        {#if showGo && goView.canReturn}<span><kbd>{commandModifier}⇧↵</kbd> Return</span>{/if}
      {/if}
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

  .update-notice .notice {
    color: var(--ink);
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

  footer button {
    background: var(--canvas);
    border: 0;
    color: var(--secondary);
    padding: 0;
    pointer-events: auto;
    white-space: nowrap;
  }

  footer button:hover {
    color: var(--ink);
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
