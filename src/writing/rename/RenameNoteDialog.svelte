<script lang="ts">
  import { Dialog } from "bits-ui";
  import "../../ui/note-dialog.css";
  import type { NoteRename } from "./note-rename.svelte";

  let { rename }: { rename: NoteRename } = $props();
  const id = $props.id();
  let field: HTMLInputElement;

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void confirm();
  }

  async function confirm() {
    if (!(await rename.confirm())) field.focus();
  }

  function onTitleKey(event: KeyboardEvent) {
    if (event.isComposing || event.key !== "Enter") return;

    event.preventDefault();
    void confirm();
  }
</script>

<Dialog.Root
  open
  onOpenChange={(open) => {
    if (!open) rename.cancel();
  }}
>
  <Dialog.Overlay class="note-mutation-overlay" />
  <Dialog.Content
    class="note-mutation-dialog rename-note-dialog"
    interactOutsideBehavior="ignore"
    onEscapeKeydown={(event) => {
      if (rename.locked || event.isComposing) event.preventDefault();
    }}
    onOpenAutoFocus={(event) => {
      event.preventDefault();
      field.focus({ preventScroll: true });
      field.select();
    }}
  >
    <form onsubmit={submit}>
      <Dialog.Title class="rename-note-heading">Rename Note</Dialog.Title>
      <label for={`${id}-title`}>Note title</label>
      <input
        bind:this={field}
        id={`${id}-title`}
        type="text"
        value={rename.draft?.title ?? ""}
        aria-invalid={Boolean(rename.error)}
        aria-describedby={rename.error ? `${id}-error` : undefined}
        readonly={rename.locked}
        oninput={(event) => rename.input(event.currentTarget.value)}
        onkeydown={onTitleKey}
      />
      {#if rename.error}<p id={`${id}-error`} class="error" role="alert">{rename.error}</p>{/if}
      <div class="actions">
        <Dialog.Close class="note-mutation-cancel" type="button" disabled={rename.locked}>
          Cancel
        </Dialog.Close>
        <button type="submit" class="primary" disabled={rename.submitting}>Rename</button>
      </div>
    </form>
  </Dialog.Content>
</Dialog.Root>

<style>
  :global(.rename-note-dialog) {
    width: min(380px, calc(100vw - 32px));
    padding: 24px;
  }

  :global(.rename-note-heading) {
    font: 600 20px/1.28 var(--chrome-family);
    margin: 0 0 14px;
  }

  label {
    display: block;
    color: var(--secondary);
    margin-bottom: 6px;
  }

  input,
  button,
  :global(.rename-note-dialog .note-mutation-cancel) {
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    font: inherit;
    padding: 6px 11px;
  }

  input {
    background: var(--canvas);
    width: 100%;
  }

  :global(.rename-note-dialog .note-mutation-cancel) {
    background: transparent;
  }

  button:enabled,
  :global(.rename-note-dialog .note-mutation-cancel:enabled) {
    cursor: pointer;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--primary-ink);
  }

  button.primary:enabled:hover {
    background: var(--focus);
  }

  button:disabled {
    opacity: 0.55;
  }

  .error {
    color: var(--danger);
    margin: 6px 0 0;
  }

  .actions {
    display: flex;
    justify-content: end;
    gap: 8px;
    margin-top: 16px;
  }
</style>
