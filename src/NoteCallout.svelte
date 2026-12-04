<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, children, kind }: { label?: Snippet; children?: Snippet; kind?: string } = $props();
</script>

<aside class="note-block" data-tone={kind === "warning" ? "warning" : "info"}>
  <h2>{@render label?.()}</h2>
  {@render children?.()}
</aside>
