<script lang="ts">
  import { onMount } from "svelte";
  import type { NoteRename } from "./note-rename.svelte";

  let { rename }: { rename: NoteRename } = $props();
  const id = $props.id();
  let dialog: HTMLDialogElement;
  let field: HTMLInputElement;

  onMount(() => {
    dialog.showModal();
    field.focus();
    field.select();

    return () => dialog.close();
  });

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

  function onDialogKey(event: KeyboardEvent) {
    if (event.isComposing || event.key !== "Escape") return;

    event.preventDefault();
    event.stopPropagation();
    rename.cancel();
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby={`${id}-heading`}
  onkeydown={onDialogKey}
  oncancel={(event) => {
    event.preventDefault();
    rename.cancel();
  }}
>
  <form onsubmit={submit}>
    <h2 id={`${id}-heading`}>Rename Note</h2>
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
      <button type="button" disabled={rename.locked} onclick={rename.cancel}>Cancel</button>
      <button type="submit" class="primary" disabled={rename.submitting}>Rename</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(380px, calc(100vw - 32px));
    padding: 24px;
    color: var(--ink);
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 48%);
  }

  h2 {
    font: 600 20px/1.28 var(--chrome-family);
    margin: 0 0 14px;
  }

  label {
    display: block;
    color: var(--secondary);
    margin-bottom: 6px;
  }

  input,
  button {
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

  button {
    background: transparent;
  }

  button:enabled {
    cursor: pointer;
  }

  button:enabled:hover {
    background: var(--hover);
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
