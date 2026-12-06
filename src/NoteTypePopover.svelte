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
    onCreate: () => void;
  };

  let { listId, presentation, onSelect, onChoose, onLink, onCreate }: Props = $props();
  const choices = $derived(presentation?.kind === "choices" ? presentation : undefined);
  let matches = $state<HTMLDivElement>();

  $effect(() => {
    if (presentation?.kind !== "match" || !matches) return;

    const active = matches.children[presentation.selected];

    if (active instanceof HTMLElement) {
      const bottom = active.offsetTop + active.offsetHeight - matches.clientHeight;
      matches.scrollTop = Math.min(active.offsetTop, Math.max(matches.scrollTop, bottom));
    }
  });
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
  <div class="matches" bind:this={matches}>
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
    {#if presentation.canCreate}
      <button
        class="match"
        class:active={presentation.selected === presentation.notes.length}
        type="button"
        onmousedown={(event) => event.preventDefault()}
        onclick={onCreate}>Create “{presentation.query.title.trim()}”…</button
      >
    {/if}
  </div>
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
  {#if presentation?.kind === "match"}
    <span><kbd>↑↓</kbd> Select</span>
    <span
      ><kbd>↵</kbd> {presentation.selected === presentation.notes.length ? "Choose" : "Link"}</span
    >
  {/if}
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
    width: 100%;
  }

  .matches {
    max-height: min(298px, 42vh);
    overflow-y: auto;
    overscroll-behavior: contain;
    position: relative;
    scrollbar-width: thin;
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
