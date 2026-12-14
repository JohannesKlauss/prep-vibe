<script lang="ts">
  import { Pencil, X } from "@lucide/svelte";
  import { Tooltip } from "bits-ui";
  import Button from "../../ui/Button.svelte";
  import TooltipButton from "../../ui/TooltipButton.svelte";
  import type { NotePath } from "../../workspace/campaign-workspace";
  import { relativeNoteDestination } from "../../authoring/note-links/note-destination";
  import { noteTypeLabel, parentTypeFor } from "../notes/note-properties";
  import type { WritingScreenModel } from "../../writing/writing-screen.svelte";

  let { child, screen }: { child: NotePath; screen: WritingScreenModel } = $props();

  const hierarchy = $derived(screen.noteHierarchy);
  const parentType = $derived(parentTypeFor(hierarchy.noteAt(child)?.properties.type));

  const parent = $derived(parentType && hierarchy.placementFor(child));

  const parentNote = $derived(parent?.kind === "resolved" && hierarchy.noteAt(parent.path));

  const unavailable = $derived(!screen.canChangeNoteParent());

  function openParent(event: MouseEvent, path: NotePath) {
    event.preventDefault();
    void screen.openNote(path);
  }
</script>

{#if parent && parentType}
  <div class="room-parent-details">
    {#if parentNote}
      <span
        >belongs to <a
          href={relativeNoteDestination(child, parentNote.path)}
          data-note-path={parentNote.path}
          onclick={(event) => openParent(event, parentNote.path)}>{parentNote.title}</a
        ></span
      >
    {:else if parent.kind === "unresolved"}
      <span title={parent.destination || undefined}>Parent {parentType} unavailable</span>
    {:else if parent.kind === "cycle"}
      <span title={parent.destination}>Parent {parentType} creates a cycle</span>
    {/if}
    {#if parent.kind === "unassigned"}
      <Button
        data-room-parent-choose=""
        aria-disabled={unavailable}
        onclick={() => screen.openNoteParentChooser(child)}>Set parent {parentType}…</Button
      >
    {:else}
      <Tooltip.Provider delayDuration={180} ignoreNonKeyboardFocus>
        <TooltipButton
          label={`Change parent ${parentType}`}
          choose
          {unavailable}
          onclick={() => screen.openNoteParentChooser(child)}
          ><Pencil size={14} aria-hidden="true" /></TooltipButton
        >
        <TooltipButton
          label={`Detach from ${noteTypeLabel(parentType)}`}
          {unavailable}
          onclick={() => void screen.detachNoteParent(child)}
          ><X size={15} aria-hidden="true" /></TooltipButton
        >
      </Tooltip.Provider>
    {/if}
  </div>
{/if}

<style>
  .room-parent-details {
    align-items: center;
    color: var(--secondary);
    display: flex;
    flex-wrap: wrap;
    font: 13px/1.4 var(--chrome-family);
    gap: 2px;
    margin-block-start: 4px;
    min-height: 24px;
  }

  a {
    color: var(--accent);
    overflow-wrap: anywhere;
    text-underline-offset: 3px;
  }

  a:hover {
    color: var(--focus);
  }
</style>
