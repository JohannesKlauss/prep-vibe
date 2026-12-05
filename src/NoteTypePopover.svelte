<script lang="ts">
  import NoteTypeOptions from "./NoteTypeOptions.svelte";
  import type { NoteType } from "./note-properties";
  import type { TypePickerPresentation } from "./typed-note";

  type Props = {
    listId: string;
    presentation: TypePickerPresentation | undefined;
    onSelect: (type: NoteType) => void;
    onChoose: (type: NoteType) => void;
  };

  let { listId, presentation, onSelect, onChoose }: Props = $props();
  const choices = $derived(presentation?.kind === "choices" ? presentation : undefined);
</script>

{#if choices}
  <p class="prompt" title={choices.title}>Create “{choices.title}” as</p>
  <NoteTypeOptions
    {listId}
    options={choices.options}
    selected={choices.selected.type}
    onHover={onSelect}
    {onChoose}
  />
{:else if presentation && presentation.kind !== "choices"}
  <p class="message">{presentation.label}</p>
{/if}

<div class="keys" aria-hidden="true">
  {#if choices}
    <span><kbd>↑↓</kbd> Select type</span>
    {#if choices.selected.plan}
      <span><kbd>↵</kbd> Create and Link</span>
    {/if}
  {/if}
  <span><kbd>Esc</kbd> Dismiss</span>
</div>

<style>
  .prompt,
  .message,
  .keys {
    padding-inline: 8px;
  }

  .prompt,
  .message {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .prompt {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-weight: 600;
    overflow: hidden;
    padding-block: 1px 8px;
  }

  .keys {
    color: var(--secondary);
    display: flex;
    flex-wrap: wrap;
    font-size: 11px;
    gap: 3px 12px;
    padding-block: 8px 0;
  }

  .keys span {
    white-space: nowrap;
  }

  kbd {
    color: var(--ink);
    font: inherit;
    font-weight: 600;
    margin-inline-end: 2px;
  }
</style>
