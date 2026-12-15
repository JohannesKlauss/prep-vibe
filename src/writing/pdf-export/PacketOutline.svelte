<script lang="ts">
  import { Checkbox } from "bits-ui";
  import { Check, GripVertical, Plus, Search, Unlink } from "@lucide/svelte";
  import { tick } from "svelte";
  import { noteTypeLabel } from "../../campaign/notes/note-properties";
  import Button from "../../ui/Button.svelte";
  import type { NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
  import { headingLevels, type PacketEdit, type PacketPlan } from "./packet-plan";
  import { keyboardPacketMove, reorderPacket } from "./packet-reorder.svelte";

  type Branches = PacketPlan["roots"];

  let {
    plan,
    catalog,
    unavailable,
    disabled,
    onEdit,
  }: {
    plan: PacketPlan;
    catalog: readonly TypedNoteEntry[];
    unavailable: readonly NotePath[];
    disabled: boolean;
    onEdit: (edit: PacketEdit) => void;
  } = $props();

  const id = $props.id();
  let query = $state("");
  let search: HTMLInputElement;
  const reorder = reorderPacket((edit) => onEdit(edit));
  const drag = $derived(reorder.current);

  const byPath = $derived(new Map(catalog.map((note) => [note.path, note])));
  const included = $derived(includedPaths(plan.roots));
  const filter = $derived(query.trim().toLowerCase());

  const matches = $derived(
    filter
      ? catalog.filter(
          ({ path, title }) =>
            !included.has(path) &&
            (title.toLowerCase().includes(filter) || path.toLowerCase().includes(filter)),
        )
      : [],
  );

  function includedPaths(roots: Branches): ReadonlySet<NotePath> {
    const result = new Set<NotePath>();
    const pending = [...roots];

    for (const { path, children } of pending) {
      result.add(path);
      pending.push(...children);
    }

    return result;
  }

  async function editAndFocusSearch(edit: PacketEdit) {
    onEdit(edit);
    await tick();
    search?.focus({ preventScroll: true });
  }

  function checkboxId(path: NotePath) {
    return `${id}-${encodeURIComponent(path)}`;
  }

  async function detach(path: NotePath) {
    onEdit({ kind: "detach", path });
    await tick();
    document.getElementById(checkboxId(path))?.focus({ preventScroll: true });
  }

  async function reorderFromCheckbox(
    event: KeyboardEvent & { currentTarget: HTMLButtonElement },
    siblings: Branches,
    index: number,
  ) {
    const move = keyboardPacketMove(event, siblings, index);

    if (!move) return;

    const target = event.currentTarget;
    event.preventDefault();
    onEdit(move);
    await tick();
    target.focus({ preventScroll: true });
  }
</script>

<section class="packet-editor" aria-label="Packet settings">
  <input
    class="title-input"
    aria-label="Export title"
    placeholder="Export title"
    value={plan.title}
    {disabled}
    oninput={(event) => onEdit({ kind: "set-title", title: event.currentTarget.value })}
  />

  <label class="search-field">
    <Search size={15} aria-hidden="true" />
    <input
      bind:this={search}
      bind:value={query}
      type="search"
      placeholder="Find a note…"
      aria-label="Find a note"
      {disabled}
    />
  </label>

  {#if filter}
    {#if matches.length}
      <ul class="results" aria-label="Notes to add">
        {#each matches as note (note.path)}
          <li>
            <Button
              class="add-note"
              {disabled}
              aria-label={`Add ${note.title}`}
              onclick={() => {
                query = "";
                void editAndFocusSearch({ kind: "add", path: note.path });
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span><strong>{note.title}</strong><small>{note.path}</small></span>
            </Button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty-search" role="status">No matching notes to add.</p>
    {/if}
  {/if}

  {#if plan.roots.length}
    {@render rows(plan.roots, 0)}
  {:else}
    <p class="empty-outline">Find a note to add to the packet.</p>
  {/if}
</section>

{#snippet rows(siblings: Branches, depth: number)}
  <ul
    class="packet-tree"
    class:nested={depth > 0}
    class:drop-end={drag?.before === undefined &&
      drag &&
      siblings.some(({ path }) => path === drag?.path)}
    aria-label={depth ? "Nested notes" : "Campaign notes in export order"}
    ondragover={(event) => reorder.preview(event, siblings)}
    ondrop={reorder.drop}
  >
    {#each siblings as branch, index (branch.path)}
      {@const { path, children, level } = branch}
      {@const note = byPath.get(path)}
      {@const title = note?.title ?? path}
      <li data-export-note={path} class:drop-before={drag?.before === path && drag.path !== path}>
        <div class="packet-note" role="group" aria-label={title}>
          <span
            class="grip"
            draggable={!disabled}
            ondragstart={(event) => reorder.start(event, path)}
            ondragend={reorder.cancel}
            title="Drag to reorder, or focus the checkbox and press Option + Up or Down"
            aria-hidden="true"><GripVertical size={15} /></span
          >
          <Checkbox.Root
            id={checkboxId(path)}
            class="include-note"
            checked
            {disabled}
            aria-label={`Include ${title}`}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onCheckedChange={(checked) => {
              if (!checked) void editAndFocusSearch({ kind: "exclude", path });
            }}
            onkeydown={(event) => void reorderFromCheckbox(event, siblings, index)}
          >
            <Check size={13} strokeWidth={2.5} aria-hidden="true" />
          </Checkbox.Root>
          <span class="note-label" title={path}>
            <strong>{title}</strong>
            {#if unavailable.includes(path)}
              <small class="unavailable">Links unchecked</small>
            {:else if note}
              <small>{noteTypeLabel(note.properties.type) ?? "General"}</small>
            {/if}
          </span>
          <select
            aria-label={`Heading level for ${title}`}
            value={level}
            {disabled}
            onchange={(event) => {
              const next = headingLevels[event.currentTarget.selectedIndex];
              if (next !== undefined) onEdit({ kind: "set-level", path, level: next });
            }}
          >
            {#each headingLevels as option (option)}
              <option value={option}>H{option}</option>
            {/each}
          </select>
          {#if depth > 0}
            <Button
              size="icon"
              {disabled}
              aria-label={`Detach ${title}`}
              title="Detach for PDF export"
              onclick={() => void detach(path)}><Unlink size={14} aria-hidden="true" /></Button
            >
          {/if}
        </div>
        {#if children.length}{@render rows(children, depth + 1)}{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<style>
  .packet-editor {
    padding: 0 22px 22px;
    overflow: auto;
    min-width: 0;
    min-height: 0;
    scrollbar-color: var(--divider) transparent;
  }

  .title-input,
  .search-field {
    background: var(--chrome);
    border: 0;
    border-radius: var(--control-radius);
    color: var(--ink);
    font: inherit;
  }

  .title-input {
    width: 100%;
    min-height: 34px;
    padding: 7px 10px;
  }

  .search-field {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--secondary);
    padding: 0 9px;
    margin: 9px 0 10px;
  }

  .search-field:focus-within {
    outline: 1px solid var(--focus);
  }

  .search-field input {
    background: transparent;
    border: 0;
    color: var(--ink);
    font: inherit;
    min-width: 0;
    width: 100%;
    min-height: 31px;
    padding: 4px 0;
    outline: none;
  }

  .packet-tree,
  .results {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .results {
    border-block-end: 1px solid var(--divider);
    margin-block-end: 10px;
    padding-block-end: 8px;
  }

  .packet-editor :global(.add-note) {
    justify-content: flex-start;
    gap: 8px;
    color: var(--ink);
    text-align: start;
    width: 100%;
    padding: 4px 6px;
  }

  .packet-editor :global(.add-note > span) {
    min-width: 0;
  }

  .packet-editor :global(.add-note :is(strong, small)) {
    display: block;
    overflow-wrap: anywhere;
  }

  .nested {
    margin: 2px 0 0 10px;
    padding-inline-start: 6px;
    border-inline-start: 1px solid var(--divider);
  }

  .packet-note {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 2px 6px;
    border-radius: 6px;
  }

  .packet-note:hover,
  .packet-note:focus-within {
    background: color-mix(in srgb, var(--accent) 10%, var(--elevated));
  }

  .drop-before {
    box-shadow: inset 0 2px var(--accent);
  }

  .drop-end {
    box-shadow: 0 2px var(--accent);
  }

  .grip {
    color: var(--secondary);
    display: flex;
    flex: none;
    padding-block: 7px;
    cursor: grab;
  }

  .packet-editor :global(.include-note) {
    display: grid;
    place-items: center;
    width: 17px;
    height: 17px;
    border-radius: 4px;
    border: 0;
    background: var(--accent);
    color: var(--primary-ink);
    padding: 0;
    flex: none;
    cursor: pointer;
  }

  .note-label {
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex: 1;
    min-width: 0;
    font-size: 12px;
  }

  .note-label strong {
    font-weight: 560;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  small,
  .empty-search,
  .empty-outline {
    color: var(--secondary);
  }

  .note-label small {
    flex: none;
    font-size: 11px;
  }

  .note-label .unavailable {
    color: var(--danger);
  }

  select {
    background: var(--chrome);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    flex: none;
    font: inherit;
    font-size: 11px;
    min-height: 23px;
  }

  .empty-search {
    margin: 4px 0 12px;
  }

  .empty-outline {
    text-align: center;
    padding: 28px 8px;
  }

  @media (width <= 760px) {
    .packet-editor {
      padding-block-start: 17px;
    }
  }

  @media (width <= 510px) {
    .packet-editor {
      padding-inline: 12px;
    }
  }
</style>
