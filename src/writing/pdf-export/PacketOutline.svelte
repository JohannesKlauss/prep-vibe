<script lang="ts">
  import { Checkbox, Tooltip } from "bits-ui";
  import { Check, GripVertical, Search, Unlink } from "@lucide/svelte";
  import { tick } from "svelte";
  import { noteTypeLabel } from "../../campaign/notes/note-properties";
  import Button from "../../ui/Button.svelte";
  import type { NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
  import type { PacketEdit, PacketNote, PacketPlan } from "./packet-plan";
  import { keyboardPacketMove, reorderPacket } from "./packet-reorder.svelte";

  type Row = { note: PacketNote; children: readonly Row[] };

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
  const reorder = reorderPacket((edit) => onEdit(edit));
  const drag = $derived(reorder.current);
  const byPath = $derived(new Map(catalog.map((note) => [note.path, note])));
  const matching = $derived(filterNotes(plan.outline, query.trim().toLowerCase()));

  function filterNotes(branches: readonly PacketNote[], filter: string): Row[] {
    return branches.flatMap((note) => {
      const title = byPath.get(note.path)?.title ?? note.path;
      const showGroup = title.toLowerCase().includes(filter);
      const children = filterNotes(note.children, showGroup ? "" : filter);

      return showGroup || children.length ? [{ note, children }] : [];
    });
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
    visible: readonly NotePath[],
    siblings: readonly PacketNote[],
    index: number,
  ) {
    const move = keyboardPacketMove(event, visible, siblings, index);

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
    maxlength={90}
    value={plan.title}
    {disabled}
    oninput={(event) => onEdit({ kind: "set-title", title: event.currentTarget.value })}
  />

  <label class="search-field">
    <Search size={15} aria-hidden="true" />
    <input
      bind:value={query}
      type="search"
      placeholder="Find a note…"
      aria-label="Find a note"
      {disabled}
    />
  </label>

  {#if matching.length}
    <Tooltip.Provider delayDuration={450} ignoreNonKeyboardFocus>
      {@render rows(matching, plan.outline, 0)}
    </Tooltip.Provider>
  {:else}
    <p class="empty-outline" role="status">No matching notes.</p>
  {/if}
</section>

{#snippet rows(visible: readonly Row[], siblings: readonly PacketNote[], depth: number)}
  {@const paths = visible.map(({ note }) => note.path)}
  {@const order = reorder.order(paths, drag)}
  <ul
    class="packet-tree"
    class:nested={depth > 0}
    aria-label={depth ? "Nested notes" : "Campaign notes in export order"}
    ondragover={reorder.preview}
    ondrop={reorder.drop}
  >
    {#each visible as { note: branch, children }, index (branch.path)}
      {@const { path, included } = branch}
      {@const note = byPath.get(path)}
      {@const title = note?.title ?? path}
      {@const checkbox = checkboxId(path)}
      <li
        data-export-note={path}
        class:drop-position={drag?.path === path}
        style:order={order?.get(path)}
      >
        <div class="packet-note" class:excluded={!included} role="group" aria-label={title}>
          <span
            class="grip"
            draggable={!disabled}
            ondragstart={(event) => reorder.start(event, path, paths, siblings)}
            ondragend={reorder.cancel}
            title="Drag to reorder, or focus the checkbox and press Option + Up or Down"
            aria-hidden="true"><GripVertical size={15} /></span
          >
          <label class="note-label" for={checkbox}>
            <Checkbox.Root
              id={checkbox}
              class="include-note"
              checked={included}
              {disabled}
              aria-label={`Include ${title}`}
              aria-describedby={`${checkbox}-type`}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              onCheckedChange={(checked) =>
                onEdit({ kind: "set-included", path, included: checked })}
              onkeydown={(event) => void reorderFromCheckbox(event, paths, siblings, index)}
            >
              {#if included}<Check size={13} strokeWidth={2.5} aria-hidden="true" />{/if}
            </Checkbox.Root>
            <strong {title}>{title}</strong>
            <small id={`${checkbox}-type`}>
              {(note && noteTypeLabel(note.properties.type)) ?? "General"}
            </small>
            {#if unavailable.includes(path)}
              <small class="unavailable">Links unchecked</small>
            {/if}
          </label>
          {#if depth > 0}
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    size="icon"
                    {disabled}
                    aria-label={`Detach ${title}`}
                    onclick={() => void detach(path)}
                    ><Unlink size={14} aria-hidden="true" /></Button
                  >
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="packet-tooltip" sideOffset={4}>
                  Unlink for PDF Export
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          {/if}
        </div>
        {#if children.length}{@render rows(children, branch.children, depth + 1)}{/if}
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

  .title-input:focus-visible {
    outline: 1px solid var(--focus);
    outline-offset: -2px;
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

  .packet-tree {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .nested {
    margin: 2px 0 0 12px;
    padding-inline-start: 10px;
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
    background: color-mix(in srgb, var(--accent) 10%, var(--packet-surface));
  }

  .drop-position {
    background: var(--selection);
    border-radius: 6px;
  }

  .drop-position > :is(.packet-note, .packet-tree) {
    opacity: 0.45;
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
    background: color-mix(in srgb, var(--secondary) 62%, var(--canvas));
    color: var(--primary-ink);
    padding: 0;
    flex: none;
    cursor: pointer;
  }

  .packet-editor :global(.include-note[aria-checked="true"]) {
    background: var(--accent);
  }

  .packet-editor :global(button:focus-visible) {
    outline: 1px solid var(--focus);
    outline-offset: 1px;
  }

  .note-label {
    display: flex;
    align-items: center;
    align-self: stretch;
    gap: 7px;
    flex: 1;
    min-width: 0;
    cursor: pointer;
  }

  .note-label strong {
    min-width: 0;
    font-size: 12px;
    font-weight: 560;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  small,
  .excluded strong,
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

  .empty-outline {
    display: grid;
    place-items: center;
    min-height: 180px;
    margin-block-start: 12px;
    text-align: center;
    padding: 24px 12px;
  }

  :global(.packet-tooltip) {
    z-index: 32;
    background: var(--elevated);
    border-radius: var(--control-radius);
    box-shadow: 0 4px 12px rgb(0 0 0 / 35%);
    color: var(--ink);
    font: 12px/1.4 var(--chrome-family);
    padding: 4px 8px;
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
