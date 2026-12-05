<script lang="ts">
  import type { NoteType } from "./note-properties";
  import type { TypePickerPresentation } from "./typed-note";

  type Props = {
    listId: string;
    presentation: TypePickerPresentation | undefined;
    onSelect: (type: NoteType) => void;
    onChoose: (type: NoteType) => void;
  };

  let { listId, presentation, onSelect, onChoose }: Props = $props();
  let list = $state<HTMLDivElement>();
  const choices = $derived(presentation?.kind === "choices" ? presentation : undefined);
  const selected = $derived(choices?.options.find((option) => option.type === choices?.selected));

  $effect(() => {
    if (!selected || !list) return;

    const active = list.querySelector<HTMLButtonElement>('[aria-selected="true"]');

    if (!active) return;

    const bottom = active.offsetTop + active.offsetHeight;
    list.scrollTop = Math.min(
      active.offsetTop,
      Math.max(list.scrollTop, bottom - list.clientHeight),
    );
  });
</script>

{#if choices}
  <p class="prompt" title={choices.title}>Create “{choices.title}” as</p>
  <div id={listId} class="types" role="listbox" aria-label="Note type" bind:this={list}>
    {#each choices.options as option (option.type)}
      {@const id = `${listId}-${option.type}`}
      <button
        {id}
        type="button"
        role="option"
        tabindex="-1"
        aria-selected={option.type === choices.selected}
        aria-disabled={!option.available || undefined}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-summary`}
        onpointermove={() => onSelect(option.type)}
        onclick={() => onChoose(option.type)}
      >
        <span id={`${id}-label`} class="label">{option.label}</span>
        <span
          id={`${id}-summary`}
          class="summary"
          class:unavailable={!option.available}
          title={option.summary}>{option.summary}</span
        >
      </button>
    {/each}
  </div>
{:else if presentation?.kind === "message"}
  <p class="message">{presentation.label}</p>
{/if}

<div class="keys" aria-hidden="true">
  {#if choices}
    <span><kbd>↑↓</kbd> Select type</span>
    {#if selected?.available}
      <span><kbd>↵</kbd> Create and Link</span>
    {/if}
  {/if}
  <span><kbd>Esc</kbd> Dismiss</span>
</div>

<style>
  .prompt,
  .message,
  .keys,
  button {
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

  .types {
    border-block: 1px solid var(--divider);
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding-block: 5px;
    position: relative;
  }

  button {
    background: transparent;
    border: 0;
    border-radius: 6px;
    color: inherit;
    display: block;
    cursor: pointer;
    font: inherit;
    line-height: 1.3;
    padding-block: 4px;
    text-align: start;
    width: 100%;
  }

  button:hover {
    background: var(--hover);
  }

  button[aria-disabled="true"] {
    cursor: default;
  }

  button[aria-selected="true"] {
    background: var(--selection);
    box-shadow: inset 0 0 0 1px var(--focus);
  }

  .label {
    display: block;
    font-weight: 600;
  }

  .summary {
    color: var(--secondary);
    display: block;
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .unavailable {
    color: var(--warning);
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
