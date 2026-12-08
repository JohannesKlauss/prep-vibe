<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    label,
    children,
    kind,
    layout,
    repeatsTitle,
  }: {
    label?: Snippet;
    children?: Snippet;
    kind?: string;
    layout?: string;
    repeatsTitle?: string;
  } = $props();

  const id = $props.id();
</script>

{#if layout}
  <aside class={`note-rich note-rich-${layout}`} aria-labelledby={id} data-note-block>
    <h2 class="note-rich-heading" {id}>
      {#if repeatsTitle === "true"}
        Stat sheet
      {:else}
        {@render label?.()}
      {/if}
    </h2>
    <div class="note-rich-body">{@render children?.()}</div>
  </aside>
{:else}
  <aside class="note-block" data-tone={kind === "warning" ? "warning" : "info"} data-note-block>
    <h2>{@render label?.()}</h2>
    {@render children?.()}
  </aside>
{/if}
