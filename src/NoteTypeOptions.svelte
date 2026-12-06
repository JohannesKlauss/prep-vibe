<script lang="ts">
  import type { NoteType } from "./note-properties";
  import { noteTypeOptionId, type NoteTypeOption } from "./typed-note";

  type Props = {
    listId: string;
    options: readonly NoteTypeOption[];
    selected: NoteType;
    disabled?: boolean;
    onHover?: (type: NoteType) => void;
    onChoose: (type: NoteType) => void;
  };

  let { listId, options, selected, disabled = false, onHover, onChoose }: Props = $props();
  let list = $state<HTMLDivElement>();

  $effect(() => {
    const active = list?.querySelector<HTMLButtonElement>(
      `[id="${noteTypeOptionId(listId, selected)}"]`,
    );

    if (!active || !list) return;

    const bottom = active.offsetTop + active.offsetHeight;
    list.scrollTop = Math.min(
      active.offsetTop,
      Math.max(list.scrollTop, bottom - list.clientHeight),
    );
  });
</script>

<div id={listId} class="types" role="listbox" aria-label="Note type" bind:this={list}>
  {#each options as option (option.type)}
    {@const id = noteTypeOptionId(listId, option.type)}
    <button
      {id}
      type="button"
      role="option"
      tabindex="-1"
      aria-selected={option.type === selected}
      aria-disabled={disabled || Boolean(option.collision) || undefined}
      {disabled}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-summary`}
      onpointermove={() => onHover?.(option.type)}
      onmousedown={(event) => event.preventDefault()}
      onclick={() => onChoose(option.type)}
    >
      <span id={`${id}-label`} class="label">{option.label}</span>
      <span
        id={`${id}-summary`}
        class="summary"
        class:unavailable={Boolean(option.collision)}
        title={option.summary}>{option.summary}</span
      >
    </button>
  {/each}
</div>

<style>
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
    padding-inline: 8px;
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
</style>
