<script lang="ts">
  import { Result } from "@praha/byethrow";
  import type { ReadEmbedSource } from "../../authoring/embeds/embed-content";
  import type { NoteContext } from "../../authoring/pfm/pfm";
  import { noteTypeLabel } from "../../campaign/notes/note-properties";
  import { watchNoteLinkPreview, type PreviewRequest } from "./note-link-hover";
  import { placeNoteLinkPreview } from "./note-link-position";
  import { summarizeLinkedNote, type LinkedNoteSummary } from "./note-link-summary";

  let {
    pane,
    context,
    read,
  }: {
    pane: HTMLElement | undefined;
    context: NoteContext;
    read: ReadEmbedSource;
  } = $props();

  type PreviewSummary =
    | LinkedNoteSummary
    | { kind: "unavailable"; title: string; reason: "missing-note" | "read-failed" };

  const id = $props.id();
  let preview = $state.raw<{ request: PreviewRequest; summary: PreviewSummary }>();
  let card = $state<HTMLElement>();
  let close: ((restoreFocus?: boolean) => void) | undefined;

  async function loadSummary(link: HTMLElement): Promise<PreviewSummary> {
    const note = context.campaign.notes.find(({ path }) => path === link.dataset.notePath);
    const title = note?.title ?? (link.textContent?.trim() || "Linked note");

    if (!note) return { kind: "unavailable", title, reason: "missing-note" };

    const unreadable = { kind: "unavailable", title, reason: "read-failed" } as const;

    try {
      const loaded = await read(note.path, context);

      if (Result.isFailure(loaded)) return { ...unreadable, reason: loaded.error };

      return loaded.value.document.projection.failed
        ? unreadable
        : summarizeLinkedNote(loaded.value, title);
    } catch {
      return unreadable;
    }
  }

  $effect(() => {
    if (!pane) return;

    const controller = watchNoteLinkPreview(pane, {
      card: () => card,
      async show(request, isCurrent) {
        const summary = await loadSummary(request.link);

        if (isCurrent()) preview = { request, summary };
      },
      hide() {
        preview = undefined;
      },
    });

    close = controller.close;

    return controller.dispose;
  });

  function describeLink(link: HTMLElement) {
    const description = link.getAttribute("aria-describedby");
    link.setAttribute("aria-describedby", description ? description + " " + id : id);

    return () => {
      if (description === null) link.removeAttribute("aria-describedby");
      else link.setAttribute("aria-describedby", description);
    };
  }

  $effect(() => {
    if (!preview || !card) return;

    const { request } = preview;
    const element = card;
    const place = () => placeNoteLinkPreview(element, request, pane);

    if (!place()) {
      close?.(true);

      return;
    }

    const clearDescription = describeLink(request.link);

    const reposition = () => {
      if (!place()) close?.(true);
    };

    window.addEventListener("resize", reposition);

    if (request.trigger.kind === "keyboard" && document.activeElement === request.trigger.focus) {
      element.focus({ preventScroll: true });
    }

    return () => {
      window.removeEventListener("resize", reposition);
      clearDescription();
    };
  });

  function typeText(summary: PreviewSummary) {
    if (summary.kind === "note") return noteTypeLabel(summary.noteType) ?? "Note";

    return summary.reason === "missing-note" ? "Missing note" : "Note unavailable";
  }
</script>

{#if preview}
  {@const summary = preview.summary}
  <div {id} role="tooltip" tabindex="-1" class="note-link-preview" bind:this={card}>
    <div class="preview-inner">
      <header>
        <h2>{summary.title}</h2>
        <p class:unavailable={summary.kind === "unavailable"}>{typeText(summary)}</p>
      </header>
      {#if summary.kind === "note"}
        {#if summary.fields.length || summary.excerpt}
          <div class="preview-copy">
            {#if summary.fields.length}
              <dl>
                {#each summary.fields as { label, text } (label)}
                  <dt>{label}</dt>
                  <dd>{text}</dd>
                {/each}
              </dl>
            {/if}
            {#if summary.excerpt}<p>{summary.excerpt}</p>{/if}
          </div>
        {/if}
      {:else}
        <p class="preview-copy">
          {summary.reason === "missing-note"
            ? "This note could not be found in the campaign."
            : "Prep Vibe couldn’t read the linked note."}
        </p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .note-link-preview {
    position: fixed;
    z-index: 2;
    width: 364px;
    border-radius: 8px;
    background: var(--elevated);
    color: var(--ink);
    outline: 1px solid var(--divider);
    box-shadow: 0 8px 24px rgb(0 0 0 / 42%);
    visibility: hidden;
  }

  .note-link-preview:focus-visible {
    outline: 2px solid var(--focus);
  }

  .note-link-preview::before {
    content: "";
    position: absolute;
    inset: -7px 0 auto;
    height: 7px;
  }

  .note-link-preview:global([data-side="above"])::before {
    inset: auto 0 -7px;
  }

  .preview-inner {
    max-height: var(--available-height);
    overflow: auto;
    overscroll-behavior: contain;
    border-radius: inherit;
    padding: 12px 14px;
    overflow-wrap: anywhere;
  }

  h2 {
    margin: 0;
    font: 600 15px/1.3 var(--chrome-family);
  }

  header p {
    margin: 2px 0 0;
    color: var(--secondary);
    font: 11px/1.4 var(--chrome-family);
  }

  header .unavailable {
    color: var(--danger);
  }

  .preview-copy {
    margin: 8px 0 0;
    font: 15px/1.46 var(--prose-family);
  }

  .preview-copy p,
  dl,
  dd {
    margin: 0;
  }

  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 10px;
  }

  dl + p {
    margin-top: 8px;
  }

  dt {
    color: var(--secondary);
    font: 600 12px/1.7 var(--chrome-family);
  }
</style>
