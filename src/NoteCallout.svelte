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

  const caption = $derived(
    layout === "read-aloud" ? "Read aloud" : layout === "info-box" ? "Info box" : "",
  );
</script>

{#if layout}
  <aside class={`note-rich note-rich-${layout}`} aria-labelledby={id}>
    <h2 class="note-rich-heading" {id}>
      {#if repeatsTitle === "true"}
        Stat sheet
      {:else}
        {@render label?.()}
      {/if}
      {#if caption}
        <span class="note-rich-caption">{caption}</span>
      {/if}
    </h2>
    <div class="note-rich-body">{@render children?.()}</div>
  </aside>
{:else}
  <aside class="note-block" data-tone={kind === "warning" ? "warning" : "info"}>
    <h2>{@render label?.()}</h2>
    {@render children?.()}
  </aside>
{/if}
