<script lang="ts">
  import type { GeneralNotePresentation } from "./general-note";

  type Props =
    | {
        mode: "inline";
        presentation: GeneralNotePresentation | undefined;
        listId: string;
        optionId: string;
        onChoose: () => void;
      }
    | {
        mode: "dialog";
        presentation: GeneralNotePresentation;
        messageId: string;
        error: string;
        creating: boolean;
        onDismiss: () => void;
      };

  let props: Props = $props();
  const inline = $derived(props.mode === "inline" ? props : undefined);
  const dialog = $derived(props.mode === "dialog" ? props : undefined);
  const canCreate = $derived(props.presentation?.canCreate && !dialog?.creating);
</script>

{#if dialog?.error}
  <p id={dialog.messageId} class="message error" role="alert">{dialog.error}</p>
{/if}
<div
  id={inline?.listId}
  role={inline && canCreate ? "listbox" : undefined}
  aria-label={inline && canCreate ? "Create a note" : undefined}
>
  {#if canCreate}
    <button
      id={inline?.optionId}
      class="option"
      type={inline ? "button" : "submit"}
      role={inline ? "option" : undefined}
      aria-selected={inline ? true : undefined}
      tabindex={inline ? -1 : undefined}
      onclick={inline?.onChoose}>{props.presentation?.label}</button
    >
  {:else if dialog?.creating}
    <p class="message" role="status">Creating…</p>
  {:else if props.presentation && props.presentation.label !== dialog?.error}
    <p class="message">{props.presentation.label}</p>
  {/if}
</div>
<div class="keys" aria-hidden={inline ? true : undefined}>
  {#if canCreate}
    {#if inline}<span>↑↓ Select</span>{/if}
    <span>↵ {inline ? "Create and Link" : "Create"}</span>
  {/if}
  {#if dialog}
    <button class="cancel" type="button" disabled={dialog.creating} onclick={dialog.onDismiss}>
      <span aria-hidden="true">Esc</span> Cancel
    </button>
  {:else}
    <span>Esc Dismiss</span>
  {/if}
</div>

<style>
  .option,
  .message {
    margin: 0;
    overflow-wrap: anywhere;
    padding: 5px 8px;
  }

  .option {
    background: var(--selection);
    border: 0;
    border-radius: 6px;
    box-shadow: inset 0 0 0 1px var(--focus);
    color: inherit;
    cursor: pointer;
    display: block;
    font: inherit;
    text-align: start;
    width: 100%;
  }

  .error {
    color: var(--danger);
  }

  .keys {
    align-items: center;
    color: var(--secondary);
    display: flex;
    flex-wrap: wrap;
    font-size: 11px;
    gap: 4px 12px;
    padding: 8px 8px 0;
  }

  .cancel {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: inherit;
    cursor: pointer;
    font: inherit;
    margin-inline-start: auto;
    padding: 0;
  }

  .cancel:hover:not(:disabled) {
    color: var(--ink);
  }
</style>
