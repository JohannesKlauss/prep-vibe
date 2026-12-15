<script lang="ts">
  import { ChevronRight } from "@lucide/svelte";
  import { Collapsible } from "bits-ui";
  import type { Snippet } from "svelte";
  import type { SvelteSet } from "svelte/reactivity";
  import type { NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
  import type { activeRailPath, RailGroup, RailNode } from "./note-rail";

  const {
    groups,
    active,
    collapsedSections,
    collapsedBranches,
    row,
  }: {
    groups: readonly RailGroup[];
    active: ReturnType<typeof activeRailPath>;
    collapsedSections: SvelteSet<string>;
    collapsedBranches: SvelteSet<NotePath>;
    row: Snippet<[TypedNoteEntry, TypedNoteEntry | undefined]>;
  } = $props();

  function setOpen<Key>(collapsed: SvelteSet<Key>, key: Key, open: boolean) {
    if (open) collapsed.delete(key);
    else collapsed.add(key);
  }
</script>

{#snippet chevron()}
  <span class="chevron"><ChevronRight aria-hidden="true" size={13} /></span>
{/snippet}

<div class="groups">
  {#each groups as { folder, label, roots } (folder)}
    {@const open = !collapsedSections.has(folder)}
    {@const hidesCurrent = !open && active.folder === folder}
    <Collapsible.Root
      {open}
      onOpenChange={(expanded) => setOpen(collapsedSections, folder, expanded)}
    >
      <h2>
        <Collapsible.Trigger
          aria-label={hidesCurrent ? `${label}, contains current note` : undefined}
        >
          {#snippet child({ props })}
            <button {...props} class="group-trigger">
              {@render chevron()}
              <span class="group-label">{label}</span>
              {#if hidesCurrent}<span class="current-dot" aria-hidden="true"></span>{/if}
            </button>
          {/snippet}
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Content>
        {#if open}{@render list(roots)}{/if}
      </Collapsible.Content>
    </Collapsible.Root>
  {/each}
</div>

{#snippet list(nodes: readonly RailNode[])}
  <ul>
    {#each nodes as { note, parent, children } (note.path)}
      <li>
        {#if children.length}
          {@const open = !collapsedBranches.has(note.path)}
          {@const hidesCurrent = !open && active.ancestors.has(note.path)}
          <Collapsible.Root
            {open}
            onOpenChange={(expanded) => setOpen(collapsedBranches, note.path, expanded)}
          >
            <div class="note-line branch-line">
              <Collapsible.Trigger
                aria-label={`Child notes under ${note.title}${hidesCurrent ? ", contains current note" : ""}`}
                title={open ? "Hide child notes" : "Show child notes"}
              >
                {#snippet child({ props })}
                  <button {...props} class="branch-trigger">
                    {@render chevron()}
                    {#if hidesCurrent}<span class="current-dot" aria-hidden="true"></span>{/if}
                  </button>
                {/snippet}
              </Collapsible.Trigger>
              <div class="note-title">{@render row(note, parent)}</div>
            </div>
            <Collapsible.Content class="children">
              {#if open}{@render list(children)}{/if}
            </Collapsible.Content>
          </Collapsible.Root>
        {:else}
          <div class="note-line leaf-line">
            <div class="note-title">{@render row(note, parent)}</div>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<style>
  .groups {
    --chevron-size: 13px;
    --disclosure-width: 20px;
    --note-label-inset: 8px;
    display: grid;
    gap: 12px;
    grid-template-columns: minmax(0, 1fr);
  }

  h2 {
    margin: 0 0 2px;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .group-trigger,
  .branch-trigger {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    display: flex;
    font: inherit;
  }

  .group-trigger {
    font-size: 11px;
    font-weight: 600;
    line-height: 1.4;
    min-height: 26px;
    padding: 3px 6px 3px 0;
    text-align: start;
    width: 100%;
  }

  .group-trigger:hover {
    background: var(--hover);
    color: var(--ink);
  }

  .branch-trigger {
    flex: none;
    justify-content: center;
    padding: 0;
    position: relative;
    width: var(--disclosure-width);
  }

  :is(.group-trigger, .branch-trigger):focus-visible {
    outline: 1px solid var(--focus);
    outline-offset: -1px;
  }

  .group-label {
    flex: 1;
    overflow-wrap: anywhere;
    padding-inline-start: var(--note-label-inset);
  }

  .chevron {
    display: grid;
    flex: none;
    place-items: center;
    width: var(--disclosure-width);
  }

  button[aria-expanded="true"] .chevron {
    transform: rotate(90deg);
  }

  .current-dot {
    background: var(--accent);
    border-radius: 50%;
    flex: none;
    height: 5px;
    width: 5px;
  }

  .branch-trigger .current-dot {
    position: absolute;
    inset: 4px 1px auto auto;
  }

  .note-line {
    display: flex;
    min-inline-size: 7rem;
    min-height: 30px;
  }

  .leaf-line {
    padding-inline-start: var(--disclosure-width);
  }

  .branch-line {
    border-radius: var(--control-radius);
  }

  .branch-line:hover {
    --rail-note-hover: transparent;
    background: var(--hover);
  }

  .branch-line:hover:has(:global(.rail-note[aria-current="true"])) {
    background: var(--selection);
  }

  .branch-line:hover .branch-trigger {
    color: var(--ink);
  }

  .branch-line:hover :global([data-rail-note-actions]) {
    opacity: 1;
    pointer-events: auto;
  }

  .note-title {
    flex: 1;
    min-width: 0;
  }

  .groups :global(.children) {
    border-inline-start: 1px solid var(--divider);
    margin-inline-start: calc(var(--disclosure-width) / 2);
    padding-inline-start: calc(var(--note-label-inset) + var(--chevron-size) / 2 - 1px);
  }
</style>
