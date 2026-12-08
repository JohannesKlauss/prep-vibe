<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { readerContext, type ReaderContext } from "./reader-context";

  let {
    children,
    checked,
    "data-marker": marker,
    "data-search-passage": searchPassage,
  }: {
    children?: Snippet;
    checked?: boolean;
    "data-marker"?: string;
    "data-search-passage"?: string;
  } = $props();

  const context = getContext<ReaderContext>(readerContext);
</script>

{#if checked === undefined}
  <li data-search-passage={searchPassage}>{@render children?.()}</li>
{:else}
  <li class="note-task" data-search-passage={searchPassage}>
    <input
      class="note-task-checkbox"
      type="checkbox"
      data-marker={marker}
      aria-label="Task completed"
      {checked}
      disabled={marker === undefined || !context.canToggleTasks}
      onclick={(event) => {
        event.preventDefault();

        if (marker !== undefined) {
          context.toggleTask(Number(marker));
        }
      }}
    />
    <div class:note-task-complete={checked}>{@render children?.()}</div>
  </li>
{/if}
