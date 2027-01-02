<script lang="ts">
  import { ChevronDown, ChevronUp, Search, X } from "@lucide/svelte";
  import { onMount } from "svelte";
  import Button from "../../ui/Button.svelte";
  import { isComposingKey } from "../writing-shortcuts";
  import type { NoteFind } from "./editor-find.svelte";

  let { find }: { find: NoteFind } = $props();
  let input: HTMLInputElement;
  const results = $derived(find.results);
  const count = $derived(results?.matches.length ?? 0);

  onMount(() => {
    find.bindInput(input);

    return () => find.close(false);
  });

  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || isComposingKey(event)) return;

    if (event.key === "Escape") {
      event.preventDefault();
      find.close(true);
    } else if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      find.move(event.shiftKey ? -1 : 1);
    }
  }
</script>

<svelte:window onkeydowncapture={onKey} />

<div role="search" aria-label="Find in note" class="find">
  <Search size={15} aria-hidden="true" />
  <input
    bind:this={input}
    aria-label="Find in note"
    placeholder="Find in note"
    value={results?.query ?? ""}
    oninput={(event) => find.search(event.currentTarget.value)}
    autocomplete="off"
    spellcheck="false"
  />
  <span role="status" class:empty={results?.query && !count}>
    {#if results?.query}
      {count ? `${results.index + 1} of ${count}` : "No matches"}
    {/if}
  </span>
  <Button
    size="icon"
    aria-label="Previous match"
    title="Previous match (⇧↵)"
    disabled={!count}
    onclick={() => find.move(-1)}
  >
    <ChevronUp size={16} aria-hidden="true" />
  </Button>
  <Button
    size="icon"
    aria-label="Next match"
    title="Next match (↵)"
    disabled={!count}
    onclick={() => find.move(1)}
  >
    <ChevronDown size={16} aria-hidden="true" />
  </Button>
  <div class="divider"></div>
  <Button
    size="icon"
    aria-label="Close search"
    title="Close search (Esc)"
    onclick={() => find.close(true)}
  >
    <X size={15} aria-hidden="true" />
  </Button>
</div>

<style>
  .find {
    z-index: 3;
    border: 1px solid var(--divider);
    background: var(--elevated);
    width: min(384px, 100% - 24px);
    color: var(--secondary);
    font: 13px/1.4 var(--chrome-family);
    border-radius: 9px;
    align-items: center;
    gap: 3px;
    padding: 6px 8px 6px 12px;
    display: flex;
    position: absolute;
    top: 10px;
    right: 12px;
    box-shadow: 0 6px 24px #0005;
  }

  input {
    min-width: 0;
    color: var(--ink);
    font: inherit;
    background: transparent;
    border: 0;
    flex: 1;
    padding: 4px 6px;
  }

  input:focus-visible {
    outline: none;
  }

  .find:focus-within > :global(svg) {
    color: var(--accent);
  }

  span {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    margin-right: 4px;
    font-size: 12px;
  }

  .empty {
    color: var(--danger);
  }

  .divider {
    background: var(--divider);
    width: 1px;
    height: 16px;
    margin-inline: 3px;
  }

  .find :global(button:disabled) {
    opacity: 0.4;
    cursor: default;
  }

  :global(.cm-content .find-match) {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
    border-radius: 3px;
  }

  :global(.cm-content .find-current) {
    background: var(--accent);
    color: var(--primary-ink);
    border-radius: 3px;
  }

  :global(::highlight(find-match)) {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
  }

  :global(::highlight(find-current)) {
    background: var(--accent);
    color: var(--primary-ink);
  }
</style>
