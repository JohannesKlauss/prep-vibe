<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { readerContext, type ReaderContext } from "../../writing/reader/reader-context";

  let { children }: { children?: Snippet } = $props();
  const context = getContext<ReaderContext>(readerContext);
</script>

{@render children?.()}
{@render context.roomParent?.()}
