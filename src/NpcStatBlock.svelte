<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { readNpcBlock, readerContext, type ReaderContext } from "./reader-context";

  let { label, note }: { label?: Snippet; note: string } = $props();
  const context = getContext<ReaderContext>(readerContext);
  const content = $derived(readNpcBlock(context, note));
</script>

<aside aria-label="NPC stat block" class="note-block" data-note-block>
  <h2>{@render label?.()}</h2>
  {#await content then npc}
    {#if npc.kind === "available"}
      <p>{npc.heading}</p>
      {#each npc.sampleStats as stat}
        <p>{stat}</p>
      {/each}
    {:else}
      <p>{npc.message}</p>
    {/if}
  {/await}
</aside>
