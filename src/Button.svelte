<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  // shadcn-svelte Button's native button branch, using the app's CSS tokens.
  let {
    children,
    size = "default",
    type = "button",
    ...attributes
  }: HTMLButtonAttributes & {
    children?: Snippet;
    size?: "default" | "icon";
  } = $props();
</script>

<button {...attributes} {type} data-slot="button" class:icon={size === "icon"}>
  {@render children?.()}
</button>

<style>
  button {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    justify-content: center;
    min-height: 24px;
    padding: 2px 4px;
  }

  button:hover {
    background: var(--hover);
    color: var(--ink);
  }

  .icon {
    flex: none;
    width: 24px;
  }
</style>
