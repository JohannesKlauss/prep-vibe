<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { resolveNoteLink } from "./pfm";
  import { readerContext, type ReaderContext } from "./reader-context";

  let { href = "", children }: { href?: string; children?: Snippet } = $props();
  const context = getContext<ReaderContext>(readerContext);
  const link = $derived(resolveNoteLink(context.note, href));
</script>

<span class="note-link" data-note-path={link.kind === "campaign-note" ? link.path : undefined}>
  {@render children?.()}
</span>

<style>
  .note-link {
    color: var(--accent);
    text-decoration: underline;
  }
</style>
