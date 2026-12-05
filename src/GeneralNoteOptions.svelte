<script lang="ts">
  import type { GeneralNotePresentation } from "./general-note";

  type Props = {
    presentation?: GeneralNotePresentation;
    listId?: string;
    optionId?: string;
    messageId?: string;
    error?: string;
    creating?: boolean;
    onChoose?: () => void;
    onDismiss?: () => void;
  };

  let { presentation, listId, optionId, messageId, error, creating, onChoose, onDismiss }: Props =
    $props();

  const linked = $derived(Boolean(listId));
  const canCreate = $derived(presentation?.canCreate && !creating);
</script>

{#if error}
  <p id={messageId} class="message error" role="alert">{error}</p>
{/if}
<div
  id={listId}
  role={linked && canCreate ? "listbox" : undefined}
  aria-label={linked && canCreate ? "Create a note" : undefined}
>
  {#if canCreate}
    <button
      id={optionId}
      class="option"
      type={linked ? "button" : "submit"}
      role={linked ? "option" : undefined}
      aria-selected={linked ? true : undefined}
      tabindex={linked ? -1 : undefined}
      onclick={onChoose}>{presentation?.label}</button
    >
  {:else if creating}
    <p class="message" role="status">Creating…</p>
  {:else if presentation && presentation.label !== error}
    <p class="message">{presentation.label}</p>
  {/if}
</div>
<div class="keys" aria-hidden={linked || undefined}>
  {#if canCreate}
    {#if linked}<span>↑↓ Select</span>{/if}
    <span>↵ {linked ? "Create and Link" : "Create"}</span>
  {/if}
  {#if onDismiss}
    <button class="cancel" type="button" disabled={creating} onclick={onDismiss}>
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
