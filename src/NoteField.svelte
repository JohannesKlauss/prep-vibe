<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, children }: { label?: Snippet; children?: Snippet } = $props();
</script>

{#if label}
  <div class="note-field">
    <dt>{@render label()}</dt>
    <dd>{@render children?.()}</dd>
  </div>
{:else}
  {@render children?.()}
{/if}
