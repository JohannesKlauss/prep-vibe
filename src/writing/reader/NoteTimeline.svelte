<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, children }: { label?: Snippet; children?: Snippet } = $props();
</script>

<section class="note-block" aria-label="Timeline" data-note-block>
  <h2>{@render label?.()}</h2>
  {@render children?.()}
</section>
