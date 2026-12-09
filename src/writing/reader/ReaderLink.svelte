<script lang="ts">
  import type { Snippet } from "svelte";
  import type { NotePath } from "../../workspace/campaign-workspace";

  let {
    "data-note-path": path,
    "data-note-fragment": fragment,
    children,
  }: { "data-note-path"?: NotePath; "data-note-fragment"?: string; children?: Snippet } = $props();
</script>

<span
  class="note-link"
  role="link"
  aria-disabled={!path}
  data-note-path={path}
  data-note-fragment={fragment}
>
  {@render children?.()}
</span>

<style>
  .note-link {
    color: var(--accent);
    text-decoration: underline;
  }
</style>
