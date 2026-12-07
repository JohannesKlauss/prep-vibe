<script lang="ts">
  import { AlertDialog } from "bits-ui";
  import type { writingRestoration } from "./writing-restoration.svelte";

  const { restoration }: { restoration: ReturnType<typeof writingRestoration> } = $props();
  const confirmation = $derived(restoration.confirmation);
  const busy = $derived(confirmation?.kind === "restoring");
  let cancel = $state<HTMLButtonElement>();

  $effect(() => {
    if (confirmation?.kind === "error") cancel?.focus({ preventScroll: true });
  });
</script>

<AlertDialog.Root
  open={!!confirmation}
  onOpenChange={(open) => {
    if (!open) restoration.dismiss();
  }}
>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="restore-note-overlay" />
    <AlertDialog.Content
      class="restore-note-dialog"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        cancel?.focus({ preventScroll: true });
      }}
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
        </div>
        <div class="actions">
          <AlertDialog.Cancel class="restore-note-cancel" bind:ref={cancel} disabled={busy}>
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
  :global(.restore-note-overlay) {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 48%);
    z-index: 30;
  }

  :global(.restore-note-dialog) {
    position: fixed;
    inset: 50% auto auto 50%;
    transform: translate(-50%, -50%);
    width: min(460px, calc(100% - 32px));
    max-height: calc(100dvh - 32px);
    overflow: auto;
    z-index: 31;
    background: var(--elevated);
    color: var(--ink);
    border: 1px solid var(--divider);
    border-radius: 8px;
    box-shadow: 0 16px 48px rgb(0 0 0 / 40%);
    font: 13px/1.4 var(--chrome-family);
    overflow-wrap: anywhere;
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
  :global(.restore-note-cancel) {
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

  :global(.restore-note-cancel:enabled:hover) {
    background: var(--hover);
  }

  button:disabled,
  :global(.restore-note-cancel:disabled) {
    opacity: 0.6;
  }

  @media (max-width: 440px) {
    .detail,
    .actions {
      padding-inline: 16px;
    }
  }
</style>
