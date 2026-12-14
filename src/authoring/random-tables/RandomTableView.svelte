<script lang="ts">
  import { Dice5, Pencil } from "@lucide/svelte";
  import { Result } from "@praha/byethrow";
  import Button from "../../ui/Button.svelte";
  import {
    selectRandomTableOutcome,
    type RandomTable,
    type RandomTableOutcome,
  } from "./random-table";
  import RandomTableLayout from "./RandomTableLayout.svelte";

  let {
    table,
    onEdit,
    onLayout,
  }: {
    table: RandomTable;
    onEdit?: () => void;
    onLayout?: (columns: number) => void;
  } = $props();

  let roll = $state<{ outcome: RandomTableOutcome }>();
  let previewColumns = $state<number>();

  const columns = $derived(previewColumns ?? table.columns);
  const rows = $derived(table.outcomes.length / columns);
  const rollDigits = $derived(String(table.outcomes.at(-1)?.roll).length);

  function rollDie() {
    const outcome = selectRandomTableOutcome(table, Math.random());

    if (Result.isSuccess(outcome)) roll = { outcome: outcome.value };
  }
</script>

<section class="random-table" aria-label={table.name} data-random-table>
  <header>
    <h2>{table.name}</h2>
    <div class="controls">
      {#if onLayout}
        <RandomTableLayout
          compact
          die={table.die}
          {columns}
          onChange={(value) => (previewColumns = value)}
          onCommit={(value) => {
            onLayout?.(value);
            previewColumns = undefined;
          }}
        />
      {/if}
      {#if onEdit}
        <Button size="icon" aria-label="Edit random table" onclick={onEdit}>
          <Pencil size={14} aria-hidden="true" />
        </Button>
      {/if}
      <Button
        class="table-roll"
        size="icon"
        onclick={rollDie}
        aria-label={`Roll d${table.die}`}
        title={`Roll d${table.die}`}
      >
        <Dice5 size={16} aria-hidden="true" />
      </Button>
    </div>
  </header>
  <ol role="list" style:--columns={columns} style:--rows={rows} style:--roll-digits={rollDigits}>
    {#each table.outcomes as { roll: label, text } (label)}
      <li>
        {#if roll?.outcome.roll === label}
          {#key roll}
            <span class="highlight" aria-hidden="true"></span>
          {/key}
        {/if}
        <span class="outcome"><span class="value">{label}.</span> <span>{text}</span></span>
      </li>
    {/each}
  </ol>
  <span class="sr-only" role="status">
    {#if roll}
      {#key roll}<span>{roll.outcome.roll}. {roll.outcome.text}</span>{/key}
    {/if}
  </span>
</section>

<style>
  .random-table {
    box-sizing: border-box;
    margin-block: 0.6em;
    min-width: 0;
  }

  header,
  .controls {
    display: flex;
    align-items: center;
  }

  header {
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px 12px;
  }

  h2 {
    margin: 0;
    color: var(--ink);
    font: 650 16px/1.3 var(--chrome-family);
    overflow-wrap: anywhere;
  }

  .controls {
    gap: 7px;
    color: var(--secondary);
    font: 12px/1 var(--chrome-family);
  }

  .controls :global(.table-roll) {
    color: var(--accent);
    background: var(--selection);
  }

  .controls :global(.table-roll:hover) {
    color: var(--ink);
  }

  ol {
    display: grid;
    grid-auto-flow: column;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    grid-template-rows: repeat(var(--rows), auto);
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    gap: 2px 12px;
  }

  li {
    position: relative;
    min-width: 0;
    padding-block: 4px;
    margin: 0;
    font: 15px/1.35 var(--prose-family);
    overflow-wrap: anywhere;
  }

  .value {
    inline-size: calc(var(--roll-digits) * 1ch + 0.3em);
    color: var(--secondary);
    font-variant-numeric: tabular-nums;
    text-align: start;
    white-space: nowrap;
  }

  .outcome {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    column-gap: 0.25em;
    position: relative;
  }

  .highlight {
    position: absolute;
    inset: 0 -3px;
    background: color-mix(in srgb, var(--accent) 25%, var(--canvas));
    border-radius: 4px;
    animation: fade-roll 4.5s ease-out both;
    pointer-events: none;
  }

  @keyframes fade-roll {
    0%,
    23% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .highlight {
      animation: fade-roll 4.5s steps(1, end) both;
    }
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
