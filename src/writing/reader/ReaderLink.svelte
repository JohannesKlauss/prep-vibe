<script lang="ts">
  import type { Snippet } from "svelte";
  import type { NotePath } from "../../workspace/campaign-workspace";

  let {
    "data-note-path": path,
    "data-note-fragment": fragment,
    "data-note-missing": missing,
    children,
  }: {
    "data-note-path"?: NotePath;
    "data-note-fragment"?: string;
    "data-note-missing"?: string;
    children?: Snippet;
  } = $props();
</script>

<span
  class="note-link"
  role="link"
  tabindex={path || missing !== undefined ? 0 : undefined}
  aria-disabled={!path}
  data-note-path={path}
  data-note-fragment={fragment}
  data-note-missing={missing}
>
  {@render children?.()}
</span>

<style>
  .note-link {
    color: var(--accent);
    text-decoration: underline;
  }
</style>
