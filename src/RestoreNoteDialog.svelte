<script lang="ts">
  import { AlertDialog } from "bits-ui";
  import "./note-mutation.css";
  import type { writingRestoration } from "./writing-restoration.svelte";

  const { restoration }: { restoration: ReturnType<typeof writingRestoration> } = $props();
  const confirmation = $derived(restoration.confirmation);
  const busy = $derived(confirmation?.kind === "restoring");
</script>

<AlertDialog.Root
  open={!!confirmation}
  onOpenChange={(open) => {
    if (!open) restoration.dismiss();
  }}
>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="note-mutation-overlay" />
    <AlertDialog.Content
      class="note-mutation-dialog restore-note-dialog"
      onEscapeKeydown={(event) => {
        if (busy) event.preventDefault();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restoration.restoreFocus();
      }}
    >
      {#if confirmation}
        <div class="detail">
          <AlertDialog.Title class="restore-note-title">
            {confirmation.kind === "error"
              ? "Couldn’t restore note"
              : `Restore ${confirmation.path.split("/").at(-1)}?`}
          </AlertDialog.Title>
          <p class="path">{confirmation.path}</p>
          <AlertDialog.Description class="restore-note-description" aria-live="polite">
            {#if confirmation.kind === "error"}
              {"message" in confirmation.error
                ? confirmation.error.message
                : "This note changed outside Prep Vibe."}
            {:else}
              Move this note back from Trash. Your current tab stays open.
            {/if}
          </AlertDialog.Description>
          {#if confirmation.kind === "error" && "paths" in confirmation.error}
            <ul class="paths" aria-label="Affected notes">
              {#each confirmation.error.paths.filter((path) => path !== confirmation?.path) as path (path)}
                <li class="path">{path}</li>
              {/each}
            </ul>
          {/if}
        </div>
        <div class="actions">
          <AlertDialog.Cancel class="note-mutation-cancel" disabled={busy}>
            {confirmation.kind === "error" ? "OK" : "Cancel"}
          </AlertDialog.Cancel>
          {#if confirmation.kind !== "error"}
            <button type="button" disabled={busy} onclick={restoration.confirm}>
              {busy ? "Restoring…" : "Restore"}
            </button>
          {/if}
        </div>
      {/if}
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>

<style>
  :global(.restore-note-dialog) {
    width: min(460px, calc(100% - 32px));
    font: 13px/1.4 var(--chrome-family);
  }

  .detail {
    padding: 22px 24px 16px;
  }

  :global(.restore-note-title) {
    margin: 0;
    font: 600 20px/1.28 var(--chrome-family);
  }

  .path {
    margin: 4px 0 0;
    color: var(--secondary);
    font: 11px/1.5 var(--source-family);
  }

  :global(.restore-note-description) {
    margin: 12px 0 0;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    padding: 16px 24px 22px;
  }

  button,
  :global(.restore-note-dialog .note-mutation-cancel) {
    min-height: 32px;
    padding: 5px 11px;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    background: transparent;
    color: var(--ink);
    font: inherit;
  }

  button {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--primary-ink);
    font-weight: 600;
  }

  button:enabled:hover {
    filter: brightness(1.08);
  }

  button:disabled {
    opacity: 0.6;
  }

  @media (max-width: 440px) {
    .detail,
    .actions {
      padding-inline: 16px;
    }
  }
</style>
