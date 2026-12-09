<script lang="ts">
  let {
    closeBlocked,
    closeBlockedPath,
    onKeepEditing,
    onDiscard,
  }: {
    closeBlocked: boolean;
    closeBlockedPath?: string;
    onKeepEditing: () => void;
    onDiscard: () => void;
  } = $props();

  const id = $props.id();
  let closeDialog = $state<HTMLDialogElement>();

  $effect(() => {
    const dialog = closeDialog;

    if (dialog && closeBlocked && !dialog.open) {
      dialog.showModal();
      dialog.querySelector("button")?.focus();
    }
  });
</script>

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

  .close-sheet {
    width: min(465px, calc(100% - 32px));
  }

  h2 {
    font: 600 20px/1.28 var(--chrome-family);
    margin: 0;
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

  .error {
    color: var(--danger);
  }
</style>
