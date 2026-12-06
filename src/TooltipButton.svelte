<script lang="ts">
  import { Tooltip } from "bits-ui";
  import type { Snippet } from "svelte";
  import Button from "./Button.svelte";

  let {
    label,
    children,
    onclick,
    choose,
    unavailable,
  }: {
    label: string;
    children: Snippet;
    onclick: () => void;
    choose?: boolean;
    unavailable: boolean;
  } = $props();
</script>

<Tooltip.Root>
  <Tooltip.Trigger {onclick}>
    {#snippet child({ props })}
      <Button
        {...props}
        size="icon"
        aria-label={label}
        aria-disabled={unavailable}
        data-room-parent-choose={choose ? "" : undefined}
      >
        {@render children()}
      </Button>
    {/snippet}
  </Tooltip.Trigger>
  <Tooltip.Portal>
    <Tooltip.Content role="tooltip" data-slot="tooltip-content" class="tooltip" sideOffset={4}>
      {label}
    </Tooltip.Content>
  </Tooltip.Portal>
</Tooltip.Root>

<style>
  :global([data-slot="tooltip-content"].tooltip) {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    font: 12px/1.4 var(--chrome-family);
    padding: 4px 8px;
    z-index: 4;
  }
</style>
