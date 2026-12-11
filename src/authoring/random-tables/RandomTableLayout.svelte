<script lang="ts">
  import { Slider } from "bits-ui";
  import { LayoutGrid } from "@lucide/svelte";
  import { randomTableLayouts, type Die } from "./random-table";

  let {
    die,
    columns,
    onChange,
    onCommit,
    compact = false,
  }: {
    die: Die;
    columns: number;
    onChange: (columns: number) => void;
    onCommit?: (columns: number) => void;
    compact?: boolean;
  } = $props();

  const stops = $derived(randomTableLayouts(die));
  const stop = $derived(stops.findIndex((layout) => layout.columns === columns));
  const rows = $derived(stops[stop].rows);
</script>

<div class="layout-control" class:compact>
  {#if compact}
    <LayoutGrid size={14} aria-hidden="true" />
  {/if}
  <Slider.Root
    class="layout-slider"
    type="single"
    min={0}
    max={stops.length - 1}
    step={1}
    value={stop}
    onValueChange={(index) => onChange(stops[index].columns)}
    onValueCommit={(index) => onCommit?.(stops[index].columns)}
  >
    {#snippet children({ tickItems })}
      <Slider.Range class="layout-range" />
      {#each tickItems as { index } (index)}
        <Slider.Tick {index} class="layout-tick" />
      {/each}
      <Slider.Thumb
        index={0}
        class="layout-thumb"
        aria-label="Table layout"
        aria-valuetext={`${columns} columns by ${rows} rows`}
      />
      <Slider.ThumbLabel index={0} class="layout-tooltip" role="tooltip" aria-hidden="true">
        {columns} × {rows}
      </Slider.ThumbLabel>
    {/snippet}
  </Slider.Root>
</div>

<style>
  .layout-control {
    display: grid;
    grid-template-columns: minmax(86px, 1fr);
    align-items: center;
    color: var(--secondary);
    font-size: 12px;
  }

  .compact {
    grid-template-columns: auto 70px;
    gap: 5px;
  }

  .layout-control :global(.layout-slider) {
    position: relative;
    display: flex;
    align-items: center;
    height: 31px;
    touch-action: none;
    cursor: pointer;
  }

  .layout-control :global(.layout-slider::before),
  .layout-control :global(.layout-range) {
    position: absolute;
    height: 3px;
    border-radius: 2px;
  }

  .layout-control :global(.layout-slider::before) {
    inset-inline: 0;
    background: var(--divider);
    content: "";
  }

  .layout-control :global(.layout-range) {
    background: var(--accent);
  }

  .layout-control :global(.layout-tick) {
    position: absolute;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: var(--secondary);
  }

  .layout-control :global(.layout-thumb) {
    position: absolute;
    z-index: 1;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--accent);
    cursor: grab;
  }

  .layout-control :global(.layout-thumb:focus-visible) {
    background: var(--accent);
    outline: 1px solid var(--focus);
    outline-offset: 3px;
  }

  .layout-control :global(.layout-thumb[data-active]) {
    cursor: grabbing;
  }

  .layout-control :global(.layout-tooltip) {
    display: none;
    z-index: 4;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    background: var(--elevated);
    color: var(--ink);
    font: 12px/1.35 var(--chrome-family);
    font-variant-numeric: tabular-nums;
    padding: 3px 6px;
    white-space: nowrap;
    pointer-events: none;
  }

  .layout-control
    :global(.layout-thumb:is(:hover, :focus-visible, [data-active]) + .layout-tooltip) {
    display: block;
  }
</style>
