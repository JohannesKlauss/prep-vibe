<script lang="ts">
  import { AlertDialog } from "bits-ui";
  import "../ui/note-dialog.css";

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

  let keepEditing = $state<HTMLButtonElement | null>(null);
</script>

<AlertDialog.Root
  open={closeBlocked}
  onOpenChange={(open) => {
    if (!open) onKeepEditing();
  }}
>
  <AlertDialog.Overlay class="note-mutation-overlay" />
  <AlertDialog.Content
    class="note-mutation-dialog close-sheet"
    onOpenAutoFocus={(event) => {
      if (!keepEditing) return;

      event.preventDefault();
      keepEditing.focus({ preventScroll: true });
    }}
    onCloseAutoFocus={(event) => event.preventDefault()}
  >
    <AlertDialog.Title class="close-sheet-title">Couldn’t recover unsaved changes</AlertDialog.Title
    >
    <AlertDialog.Description class="close-sheet-description" aria-live="polite">
      {#if closeBlockedPath}<strong>{closeBlockedPath}</strong> still has unsaved changes.
      {/if}
      Keep editing or discard these changes and close.
    </AlertDialog.Description>
    <div class="actions">
      <AlertDialog.Cancel bind:ref={keepEditing} class="note-mutation-cancel" type="button">
        Keep Editing
      </AlertDialog.Cancel>
      <button class="error" type="button" onclick={onDiscard}>Discard Changes and Close</button>
    </div>
  </AlertDialog.Content>
</AlertDialog.Root>

<style>
  :global(.close-sheet) {
    padding: 24px;
    width: min(465px, calc(100% - 32px));
  }

  :global(.close-sheet-title) {
    font: 600 20px/1.28 var(--chrome-family);
    margin: 0;
  }

  :global(.close-sheet-description) {
    margin-block: 1em;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 16px;
  }

  button,
  :global(.close-sheet .note-mutation-cancel) {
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
