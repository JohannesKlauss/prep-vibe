<script lang="ts">
  import type { Conflict, ConflictChoice } from "../workspace/campaign-workspace";

  type Props = {
    conflict: Conflict | undefined;
    recovered: boolean;
    choiceError: string;
    choosing: boolean;
    closeBlocked: boolean;
    closeBlockedPath?: string;
    onCancelRecovered: () => void;
    onChoose: (choice: ConflictChoice) => void;
    onKeepEditing: () => void;
    onDiscard: () => void;
  };

  let {
    conflict,
    recovered,
    choiceError,
    choosing,
    closeBlocked,
    closeBlockedPath,
    onCancelRecovered,
    onChoose,
    onKeepEditing,
    onDiscard,
  }: Props = $props();

  const id = $props.id();
  let conflictDialog = $state<HTMLDialogElement>();
  let closeDialog = $state<HTMLDialogElement>();

  $effect(() => {
    const dialog = conflictDialog;

    if (dialog && conflict && !dialog.open) {
      dialog.showModal();
      dialog.querySelector("h2")?.focus();
    }
  });

  $effect(() => {
    const dialog = closeDialog;

    if (dialog && closeBlocked && !dialog.open) {
      dialog.showModal();
      dialog.querySelector("button")?.focus();
    }
  });
</script>

{#if conflict}
  <dialog
    bind:this={conflictDialog}
    class="conflict-sheet"
    aria-labelledby={`${id}-conflict`}
    aria-describedby={`${id}-path`}
    oncancel={(event) => {
      event.preventDefault();

      if (recovered && !choosing) {
        onCancelRecovered();
      }
    }}
  >
    <h2 id={`${id}-conflict`} tabindex="-1">
      {recovered ? "Review recovered changes" : "This note changed outside Prep Vibe"}
    </h2>
    <p id={`${id}-path`} class="path">{conflict.path}</p>
    <div class="versions">
      <section>
        <h3 id={`${id}-external`}>{recovered ? "On-Disk Version" : "External Change"}</h3>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling for Markdown source) -->
        <div class="version" role="region" tabindex="0" aria-labelledby={`${id}-external`}>
          <pre>{conflict.externalState === "missing"
              ? "The original note is missing."
              : conflict.externalState === "unavailable"
                ? "The original note is unavailable."
                : conflict.externalMarkdown}</pre>
        </div>
      </section>
      <section>
        <h3 id={`${id}-draft`}>{recovered ? "Recovered Draft" : "Prep Vibe Change"}</h3>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling for Markdown source) -->
        <div class="version" role="region" tabindex="0" aria-labelledby={`${id}-draft`}>
          <pre>{conflict.draftMarkdown}</pre>
        </div>
      </section>
    </div>
    {#if choiceError}
      <p class="error" role="alert">{choiceError}</p>
    {/if}
    <div class="actions">
      {#if recovered}
        <button type="button" disabled={choosing} onclick={onCancelRecovered}>Cancel</button>
      {/if}
      <button type="button" aria-disabled={choosing} onclick={() => onChoose("external")}>
        {conflict.externalState === "missing" ? "Keep Note Deleted" : "Keep External Change"}
      </button>
      <button type="button" aria-disabled={choosing} onclick={() => onChoose("prep-vibe")}>
        {conflict.externalState === "missing" ? "Restore Recovered Draft" : "Keep Prep Vibe Change"}
      </button>
    </div>
  </dialog>
{/if}

{#if closeBlocked}
  <dialog
    bind:this={closeDialog}
    class="close-sheet"
    aria-labelledby={`${id}-close`}
    aria-describedby={`${id}-close-reason`}
    oncancel={(event) => {
      event.preventDefault();
      onKeepEditing();
    }}
  >
    <h2 id={`${id}-close`}>Couldn’t recover unsaved changes</h2>
    <p id={`${id}-close-reason`} aria-live="polite">
      {#if closeBlockedPath}<strong>{closeBlockedPath}</strong> still has unsaved changes.
      {/if}
      Keep editing or discard these changes and close.
    </p>
    <div class="actions">
      <button type="button" onclick={onKeepEditing}>Keep Editing</button>
      <button class="error" type="button" onclick={onDiscard}>Discard Changes and Close</button>
    </div>
  </dialog>
{/if}

<style>
  dialog {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    box-shadow: 0 16px 48px rgb(0 0 0 / 40%);
    color: var(--ink);
    max-height: calc(100dvh - 32px);
    padding: 24px;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 48%);
  }

  .conflict-sheet {
    border-radius: 0 0 10px 10px;
    inset: var(--window-title-bar-height, 0px) 0 auto;
    margin: 0 auto;
    max-height: calc(100dvh - var(--window-title-bar-height, 0px) - 24px);
    position: fixed;
    width: min(648px, calc(100% - 48px));
  }

  .close-sheet {
    width: min(465px, calc(100% - 32px));
  }

  h2 {
    font: 600 20px/1.28 var(--chrome-family);
    margin: 0;
  }

  .path {
    color: var(--secondary);
    font-family: var(--source-family);
    overflow-wrap: anywhere;
  }

  .versions {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  h3 {
    font-size: 13px;
    margin: 0 0 6px;
  }

  .version {
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    height: clamp(95px, 42vh, 480px);
    overflow: auto;
    padding: 12px;
  }

  pre {
    font: 14px/1.6 var(--source-family);
    margin: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 16px;
  }

  button {
    background: transparent;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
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

  .error {
    color: var(--danger);
  }
</style>
