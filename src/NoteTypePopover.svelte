<script lang="ts">
  import NoteTypeOptions from "./NoteTypeOptions.svelte";
  import type { NoteType } from "./note-properties";
  import type { TypePickerPresentation } from "./typed-note";

  type Props = {
    listId: string;
    presentation: TypePickerPresentation | undefined;
    onSelect: (type: NoteType) => void;
    onChoose: (type: NoteType) => void;
    onLink: (index: number) => void;
  };

  let { listId, presentation, onSelect, onChoose, onLink }: Props = $props();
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
{:else if presentation?.kind === "match"}
  {#each presentation.notes as note, index (note.path)}
    <button
      class="match"
      class:active={index === presentation.selected}
      type="button"
      onmousedown={(event) => event.preventDefault()}
      onclick={() => onLink(index)}
    >
      Link to {note.title}<small>{note.path}</small>
    </button>
  {/each}
{:else if presentation?.kind === "message"}
  <p class="message">{presentation.label}</p>
{/if}

<div class="keys" aria-hidden="true">
  {#if choices}
    <span><kbd>↑↓</kbd> Select type</span>
    {#if choices.selected.plan}
      <span><kbd>↵</kbd> Create and Link</span>
    {/if}
  {/if}
  {#if presentation?.kind === "match"}<span><kbd>↵</kbd> Link</span>{/if}
  <span><kbd>Esc</kbd> Dismiss</span>
</div>

<style>
  .prompt,
  .message,
  .keys {
    padding-inline: 8px;
  }

  .match {
    background: transparent;
    border: 0;
    border-radius: 6px;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 6px 8px;
    text-align: start;
  }

  .match.active {
    background: var(--selection);
    box-shadow: inset 0 0 0 1px var(--focus);
  }

  .match small {
    color: var(--secondary);
    display: block;
    overflow-wrap: anywhere;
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
