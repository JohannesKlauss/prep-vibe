<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    label,
    children,
    searchPassage,
  }: { label?: Snippet; children?: Snippet; searchPassage?: string } = $props();
</script>

{#if label}
  <div class="note-field" data-search-passage={searchPassage}>
    <dt>{@render label()}</dt>
    <dd>{@render children?.()}</dd>
  </div>
{:else}
  {@render children?.()}
{/if}
