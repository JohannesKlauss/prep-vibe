<script lang="ts">
  import type { GeneralNotePresentation } from "./general-note";

  type Props = {
    presentation: GeneralNotePresentation;
    messageId: string;
    error: string;
    creating: boolean;
    onDismiss: () => void;
  };

  let { presentation, messageId, error, creating, onDismiss }: Props = $props();
  const canCreate = $derived(presentation.canCreate && !creating);
</script>

{#if error}
  <p id={messageId} class="message error" role="alert">{error}</p>
{/if}
{#if canCreate}
  <button class="option" type="submit">{presentation.label}</button>
{:else if creating}
  <p class="message" role="status">Creating…</p>
{:else if presentation.label !== error}
  <p class="message">{presentation.label}</p>
{/if}
<div class="keys">
  {#if canCreate}<span>↵ Create</span>{/if}
  <button class="cancel" type="button" disabled={creating} onclick={onDismiss}>
    <span aria-hidden="true">Esc</span> Cancel
  </button>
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
