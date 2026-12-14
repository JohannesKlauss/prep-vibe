<script lang="ts">
  import { AlertDialog } from "bits-ui";
  import "../../ui/note-dialog.css";
  import type { NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
  import { noteTypeLabel, parentTypeFor } from "../notes/note-properties";
  import type { ReferenceOccurrence } from "./note-deletion-contract";
  import type { writingDeletion } from "./writing-deletion.svelte";

  let {
    deletion,
    notes,
  }: {
    deletion: ReturnType<typeof writingDeletion>;
    notes: readonly TypedNoteEntry[];
  } = $props();

  const confirmation = $derived(deletion.confirmation);

  const references = $derived.by(() => {
    const groups = new Map<NotePath, ReferenceOccurrence[]>();

    if (confirmation?.kind !== "preview") return groups;

    for (const occurrence of confirmation.occurrences) {
      const group = groups.get(occurrence.source);

      if (group) group.push(occurrence);
      else groups.set(occurrence.source, [occurrence]);
    }

    return groups;
  });

  const busy = $derived(confirmation?.kind === "deleting");
  const ready = $derived(confirmation?.kind === "preview");

  const removesDefinitions = $derived(
    confirmation?.kind === "preview" &&
      confirmation.occurrences.some(({ kind }) => kind === "reference-definition"),
  );

  const unlinksLabels = $derived(
    confirmation?.kind === "preview" &&
      confirmation.occurrences.some(
        ({ kind }) => kind === "inline-link" || kind === "reference-link",
      ),
  );

  const removesEmbeds = $derived(
    confirmation?.kind === "preview" &&
      confirmation.occurrences.some(({ kind }) => kind === "embed"),
  );

  const clearsNoteParents = $derived(
    confirmation?.kind === "preview" &&
      confirmation.occurrences.some(({ kind }) => kind === "note-parent"),
  );

  const parentType = $derived(parentTypeFor(confirmation?.note.properties.type));

  const referenceLabels = $derived({
    "inline-link": "Link",
    "reference-link": "Reference link",
    embed: "Embed",
    "note-parent": `Parent ${parentType ?? "note"}`,
    "reference-definition": "Reference definition",
  });
</script>

<AlertDialog.Root
  open={!!confirmation}
  onOpenChange={(open) => {
    if (!open) deletion.dismiss();
  }}
>
  <AlertDialog.Portal>
    <AlertDialog.Overlay class="note-mutation-overlay" />
    <AlertDialog.Content
      class="note-mutation-dialog delete-note-dialog"
      onEscapeKeydown={(event) => {
        if (busy) event.preventDefault();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        deletion.restoreRowFocus();
      }}
    >
      {#if confirmation}
        <AlertDialog.Title class="delete-note-title">
          {confirmation.kind === "error" && confirmation.error.kind === "cleanup-failed"
            ? "Backlink cleanup stopped"
            : `Delete ${confirmation.note.title}?`}
        </AlertDialog.Title>
        <p class="path">{confirmation.note.path}</p>
        <AlertDialog.Description class="delete-note-description" aria-live="polite">
          {#if confirmation.kind === "checking"}
            Checking campaign notes for references…
          {:else if confirmation.kind === "deleting"}
            Saving changes and moving the note to Trash…
          {:else if confirmation.kind === "error"}
            {"message" in confirmation.error
              ? confirmation.error.message
              : "This note changed outside Prep Vibe."}
          {:else}
            This note will be moved to the Mac Trash.
            {#if unlinksLabels}
              The links below will lose their destinations and keep their labels and formatting.
            {/if}
            {#if removesDefinitions}The listed reference definitions will be removed.{/if}
            {#if removesEmbeds}The listed embeds will be removed.{/if}
            {#if clearsNoteParents && parentType}
              The listed notes will lose their parent {noteTypeLabel(parentType)}.
            {/if}
          {/if}
        </AlertDialog.Description>

        {#if confirmation.kind === "error"}
          {@const error = confirmation.error}
          {@const paths = "paths" in error ? error.paths : "path" in error ? [error.path] : []}
          {#if paths.length}
            <ul class="paths" aria-label="Affected notes">
              {#each paths as path (path)}<li class="path">{path}</li>{/each}
            </ul>
          {/if}
        {:else if references.size}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling for the incoming references) -->
          <div class="references" role="region" aria-label="Incoming references" tabindex="0">
            {#each references as [path, occurrences] (path)}
              <section>
                <h3>{notes.find((note) => note.path === path)?.title ?? path}</h3>
                <p class="path">{path}</p>
                <ul>
                  {#each occurrences as occurrence}
                    <li>
                      <span>{referenceLabels[occurrence.kind]}</span><code
                        >{occurrence.excerpt}</code
                      >
                    </li>
                  {/each}
                </ul>
              </section>
            {/each}
          </div>
        {/if}

        <div class="actions">
          <AlertDialog.Cancel class="note-mutation-cancel" disabled={busy}>
            {confirmation.kind === "error" ? "Close" : "Cancel"}
          </AlertDialog.Cancel>
          {#if ready || busy}
            <button type="button" disabled={busy} onclick={deletion.confirm}>Move to Trash</button>
          {/if}
        </div>
      {/if}
    </AlertDialog.Content>
  </AlertDialog.Portal>
</AlertDialog.Root>

<style>
  :global(.delete-note-dialog) {
    width: min(510px, calc(100% - 32px));
    padding: 24px;
  }

  :global(.delete-note-title) {
    margin: 0;
    font: 600 20px/1.28 var(--chrome-family);
  }

  :global(.delete-note-description) {
    margin: 16px 0 0;
  }

  .path {
    color: var(--secondary);
    margin: 4px 0 0;
    font: 12px/1.5 var(--source-family);
  }

  .paths,
  .references ul {
    list-style: none;
    padding: 0;
    margin: 8px 0 0;
  }

  .references {
    max-height: 42dvh;
    overflow: auto;
    margin-top: 12px;
    padding: 12px;
    border-radius: var(--control-radius);
    background: var(--canvas);
    scrollbar-width: thin;
  }

  section + section {
    border-top: 1px solid var(--divider);
    margin-top: 12px;
    padding-top: 12px;
  }

  h3 {
    font-size: 13px;
    margin: 0;
  }

  .references li + li {
    margin-top: 8px;
  }

  .references li span {
    display: block;
    color: var(--secondary);
    font-size: 11px;
  }

  code {
    font: 12px/1.5 var(--source-family);
    white-space: pre-wrap;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }

  button,
  :global(.delete-note-dialog .note-mutation-cancel) {
    background: transparent;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    font: inherit;
    padding: 6px 11px;
  }

  button {
    color: var(--danger);
  }

  button:enabled:hover {
    background: var(--hover);
  }

  button:disabled {
    opacity: 0.55;
  }
</style>
