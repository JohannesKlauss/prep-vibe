<script lang="ts">
  import { AlertDialog, Dialog } from "bits-ui";
  import { pdfTitle } from "../../workspace/campaign-pdf-store";
  import "../../ui/note-dialog.css";
  import type { PdfAction } from "./writing-pdfs.svelte";

  let {
    action,
    busy,
    onSubmit,
    onDismiss,
  }: {
    action: PdfAction;
    busy: boolean;
    onSubmit: (action: PdfAction, title?: string) => Promise<string | undefined>;
    onDismiss: () => void;
  } = $props();

  const id = $props.id();
  const name = $derived(action.target.name);
  let title = $state<string>();
  let error = $state<string>();

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = await onSubmit(action, title ?? pdfTitle(name));
  }

  function onOpenChange(open: boolean) {
    if (!open && !busy) onDismiss();
  }

  function preventDismissalWhileBusy(event: Event) {
    if (busy) event.preventDefault();
  }
</script>

{#if action.kind === "rename"}
  <Dialog.Root open {onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay class="note-mutation-overlay" />
      <Dialog.Content
        class="note-mutation-dialog pdf-dialog"
        onEscapeKeydown={preventDismissalWhileBusy}
        onInteractOutside={preventDismissalWhileBusy}
      >
        <Dialog.Title>Rename PDF</Dialog.Title>
        <Dialog.Description class="visually-hidden">Choose a name for {name}.</Dialog.Description>
        <form onsubmit={submit}>
          <label for={id}>File name</label>
          <div class="filename">
            <input
              {id}
              disabled={busy}
              bind:value={
                () => title ?? pdfTitle(name),
                (value) => {
                  title = value;
                  error = undefined;
                }
              }
            />
            <span>{name.slice(-4)}</span>
          </div>
          {#if error}<p class="form-error" role="alert">{error}</p>{/if}
          <div class="actions">
            <Dialog.Close class="note-mutation-cancel" disabled={busy}>Cancel</Dialog.Close>
            <button type="submit" class="primary" disabled={busy}>Rename</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
{:else}
  <AlertDialog.Root open {onOpenChange}>
    <AlertDialog.Portal>
      <AlertDialog.Overlay class="note-mutation-overlay" />
      <AlertDialog.Content
        class="note-mutation-dialog pdf-dialog"
        onEscapeKeydown={preventDismissalWhileBusy}
      >
        <AlertDialog.Title>Delete PDF?</AlertDialog.Title>
        <AlertDialog.Description>“{name}” will be moved to the Mac Trash.</AlertDialog.Description>
        {#if error}<p class="form-error" role="alert">{error}</p>{/if}
        <div class="actions">
          <AlertDialog.Cancel class="note-mutation-cancel" disabled={busy}
            >Cancel</AlertDialog.Cancel
          >
          <button
            type="button"
            class="danger"
            disabled={busy}
            onclick={async () => {
              error = await onSubmit(action);
            }}>Move to Trash</button
          >
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>
{/if}

<style>
  :global(.pdf-dialog) {
    padding: 21px 24px;
    width: min(394px, 92vw);
  }

  :global(.pdf-dialog [data-dialog-title]),
  :global(.pdf-dialog [data-alert-dialog-title]) {
    font-size: 19px;
    line-height: 1.3;
    margin: 0 0 13px;
  }

  :global(.pdf-dialog [data-alert-dialog-description]) {
    color: var(--secondary);
    margin: 0;
  }

  form {
    display: grid;
    gap: 5px;
  }

  label,
  .filename span {
    color: var(--secondary);
  }

  .filename {
    align-items: center;
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    display: flex;
    gap: 3px;
    padding: 5px 8px;
  }

  input {
    background: transparent;
    border: 0;
    color: var(--ink);
    flex: 1;
    font: inherit;
    min-width: 0;
    padding: 0;
  }

  .filename:focus-within {
    border-color: var(--accent);
  }

  .actions {
    display: flex;
    gap: 6px;
    justify-content: flex-end;
    margin-block-start: 16px;
  }

  button {
    border: 1px solid transparent;
    border-radius: var(--control-radius);
    color: var(--primary-ink);
    cursor: pointer;
    font: inherit;
    padding: 5px 10px;
  }

  .primary {
    background: var(--accent);
  }

  .danger {
    background: var(--danger);
  }

  button:disabled {
    opacity: 0.6;
  }

  .form-error {
    color: var(--danger);
    margin: 5px 0 0;
  }

  :global(.pdf-dialog .visually-hidden) {
    clip-path: inset(50%);
    height: 1px;
    overflow: hidden;
    position: absolute;
    width: 1px;
  }
</style>
