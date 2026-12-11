<script lang="ts">
  import { getContext } from "svelte";
  import { readerContext, type ReaderContext } from "../../writing/reader/reader-context";
  import RandomTableView from "./RandomTableView.svelte";

  let { fromUtf16 }: { fromUtf16: string } = $props();
  const context = getContext<ReaderContext>(readerContext);
  const table = $derived(context.randomTableAt?.(Number(fromUtf16)));
</script>

{#if table}
  <RandomTableView {table} />
{/if}
