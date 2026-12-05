<script lang="ts">
  import type { Snippet } from "svelte";

  let { children, layout }: { children?: Snippet; layout?: string } = $props();
</script>

<dl class="note-fields" class:note-stats={layout === "stat-sheet"}>
  {@render children?.()}
</dl>
