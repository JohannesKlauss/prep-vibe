<script lang="ts">
  import { getContext } from "svelte";
  import { parseEmbedReference } from "./embed-reference";
  import NoteReader from "../../writing/reader/NoteReader.svelte";
  import { readerContext, type ReaderContext } from "../../writing/reader/reader-context";
  import { embedUnavailableMessages, loadEmbed } from "./embed-content";
  import { noteTypeLabel } from "../../campaign/notes/note-properties";

  let {
    destination,
    anchor,
    previewLabel,
  }: { destination: string; anchor?: string; previewLabel?: string } = $props();

  const context = getContext<ReaderContext>(readerContext);
  const caption = $derived(anchor ? "Linked block" : "Summary");

  const reference = $derived(
    parseEmbedReference(
      anchor ? "Block" : "Summary",
      anchor ? { destination, anchor } : { destination },
    ),
  );

  const content = $derived(
    reference && loadEmbed(reference, context.note, context.embedTrail ?? [], context.embeds.read),
  );
</script>

<aside
  class="note-rich note-embed"
  aria-label={caption}
  data-note-block
  data-note-block-label={previewLabel}
>
  {#await content}
    <p class="embed-status" role="status">Loading linked note…</p>
  {:then result}
    <header class="note-rich-heading">
      <h2>{result?.kind === "summary" ? result.card.title : (result?.title ?? "Linked note")}</h2>
      {#if anchor}
        <span>{caption}</span>
      {:else if result?.kind === "summary"}
        <span>{noteTypeLabel(result.card.noteType) ?? "General"}</span>
      {/if}
    </header>
    {#if result?.kind === "summary"}
      <p class="summary">{result.card.text}</p>
    {:else if result?.kind === "block"}
      <div class="passage">
        <NoteReader
          workspace={context.workspace}
          context={result.context}
          document={result.document}
          embeds={context.embeds}
          embedTrail={result.trail}
          typed={false}
          canToggleTasks={false}
          toggleTask={() => {}}
        />
      </div>
    {:else}
      <p class="embed-status">
        {result ? embedUnavailableMessages[result.reason] : "This embed reference is invalid."}
      </p>
    {/if}
  {/await}
</aside>

<style>
  .note-embed {
    color: var(--ink);
    white-space: normal;
  }

  :global(.cm-content) .note-embed {
    margin-block: 4px;
  }

  header {
    align-items: baseline;
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    justify-content: space-between;
  }

  header h2 {
    font: inherit;
    margin: 0;
  }

  header span {
    color: var(--secondary);
    font: 11px/1.4 var(--chrome-family);
  }

  .summary,
  .embed-status {
    margin: 0;
  }

  .summary {
    font: 16px/1.5 var(--prose-family);
  }

  .embed-status {
    color: var(--secondary);
    font: 13px/1.45 var(--chrome-family);
  }

  .passage :global(.note-reader.embedded) {
    font-size: 16px;
  }

  .passage :global(.note-rich) {
    background: transparent;
    margin: 0;
    padding: 3px 0 0;
  }
</style>
