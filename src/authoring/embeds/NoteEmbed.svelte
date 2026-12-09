<script lang="ts">
  import { SquareArrowUpRightExit } from "@lucide/svelte";
  import { getContext } from "svelte";
  import { parseEmbedReference } from "./embed-reference";
  import NoteReader from "../../writing/reader/NoteReader.svelte";
  import { readerContext, type ReaderContext } from "../../writing/reader/reader-context";
  import { embedUnavailableMessages, loadEmbed } from "./embed-content";
  import { noteTypeLabel } from "../../campaign/notes/note-properties";
  import { resolveNoteLink, relativeNoteDestination } from "../note-links/note-destination";
  import type { SourceTarget } from "../note-links/source-target";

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

  const link = $derived(reference && resolveNoteLink(context.note, reference.destination));

  const sourceTarget: SourceTarget | undefined = $derived.by(() => {
    if (!reference || link?.kind !== "campaign-note") return undefined;

    return reference.target.kind === "block"
      ? { kind: "block", path: link.path, anchor: reference.target.anchor }
      : { kind: "note", path: link.path };
  });

  const sourceHref = $derived(
    sourceTarget &&
      relativeNoteDestination(context.note.path, sourceTarget.path) +
        (sourceTarget.kind === "block" ? `#${sourceTarget.anchor}` : ""),
  );

  function openSource(event: MouseEvent) {
    event.preventDefault();

    if (sourceTarget) void context.embeds.openSource(sourceTarget);
  }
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
    {@const title =
      result?.kind === "summary" ? result.card.title : (result?.title ?? "Linked note")}
    <header class="note-rich-heading">
      <h2>{title}</h2>
      {#if anchor}
        <span>{caption}</span>
      {:else if result?.kind === "summary"}
        <span>{noteTypeLabel(result.card.noteType) ?? "General"}</span>
      {/if}
      {#if sourceHref && !(result?.kind === "unavailable" && result.reason === "missing-note")}
        <a
          class="embed-source"
          href={sourceHref}
          aria-label={`Open source note: ${title}`}
          title="Open source note"
          onclick={openSource}
        >
          <SquareArrowUpRightExit size={16} aria-hidden="true" />
        </a>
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
    align-items: start;
    display: flex;
    gap: 8px;
  }

  header h2 {
    flex: 1;
    font: inherit;
    margin: 0;
    min-width: 0;
  }

  header span {
    color: var(--secondary);
    font: 11px/1.4 var(--chrome-family);
    padding-block-start: 5px;
  }

  .embed-source {
    border-radius: var(--control-radius);
    color: var(--accent);
    display: grid;
    flex: 0 0 24px;
    height: 24px;
    margin-inline-start: auto;
    place-items: center;
  }

  .embed-source:hover,
  .embed-source:focus-visible {
    background: var(--selection);
    color: var(--focus);
  }

  .embed-source:focus-visible {
    outline: 1px solid var(--focus);
  }

  .embed-source :global(svg) {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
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
