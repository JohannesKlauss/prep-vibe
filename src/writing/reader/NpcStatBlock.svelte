<script lang="ts">
  import { getContext } from "svelte";
  import { readNpcBlock, readerContext, type ReaderContext } from "./reader-context";

  let { heading, note }: { heading?: string; note: string } = $props();
  const context = getContext<ReaderContext>(readerContext);
  const content = $derived(readNpcBlock(context, note));
</script>

<aside aria-label="NPC stat block" class="note-block" data-note-block>
  <h2>{heading}</h2>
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
