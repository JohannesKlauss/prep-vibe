<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import { readerContext, type ReaderContext } from "./reader-context";

  let {
    children,
    checked,
    "data-marker": marker,
  }: { children?: Snippet; checked?: boolean; "data-marker"?: string } = $props();

  const context = getContext<ReaderContext>(readerContext);
</script>

{#if checked === undefined}
  <li>{@render children?.()}</li>
{:else}
  <li class="note-task">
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
