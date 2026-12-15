<script lang="ts">
  import { DragDropProvider, DragOverlay, PointerSensor } from "@dnd-kit/svelte";
  import { tick, type ComponentProps, type Snippet } from "svelte";
  import type { NoteEntry, NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
  import { buildNoteHierarchy, type NoteHierarchy } from "../note-parents/note-hierarchy";
  import { noteTypeLabel, parentTypeFor } from "../notes/note-properties";
  import { noteRail } from "./note-rail";
  import NoteRailRow from "./NoteRailRow.svelte";

  type Props = {
    id?: string;
    hidden?: boolean;
    notes: readonly TypedNoteEntry[];
    hierarchy?: NoteHierarchy;
    current?: NotePath;
    choosingParentFor?: NotePath;
    onSelect: (path: NotePath, event: MouseEvent) => void;
    onDelete?: (path: NotePath, origin: HTMLButtonElement) => void;
    onRename?: (path: NotePath) => boolean;
    onParentSelect?: (path: NotePath) => void;
    onParentDrop?: (child: NotePath, parent: NotePath) => void;
    afterNotes?: Snippet;
  };

  let {
    id,
    hidden = false,
    notes,
    hierarchy,
    current,
    choosingParentFor,
    onSelect,
    onDelete,
    onRename,
    onParentSelect,
    onParentDrop,
    afterNotes,
  }: Props = $props();

  const parentIndex = $derived(hierarchy ?? buildNoteHierarchy(notes));
  const { groups, dropParents, draggablePaths } = $derived(noteRail(notes, parentIndex));
  const child = $derived(choosingParentFor && parentIndex.noteAt(choosingParentFor));
  const parentType = $derived(parentTypeFor(child?.properties.type));
  const parentLabel = $derived(parentType && noteTypeLabel(parentType));
  const choices = $derived(child ? parentIndex.eligibleParents(child.path) : []);
  const currentParent = $derived(child && parentIndex.placementFor(child.path));

  const sensors = [PointerSensor];
  let rail = $state<HTMLElement>();
  let source = $state<NotePath>();
  let target = $state<NotePath>();
  let focusedPath: NotePath | undefined;

  const eligibleDropParents = $derived(
    source && new Set(parentIndex.eligibleParents(source).map(({ path }) => path)),
  );

  const destination = $derived(target && dropParentOf(target));
  let originalScroll = 0;

  function noteFolder(path: NotePath) {
    return path.slice(0, Math.max(0, path.lastIndexOf("/")));
  }

  function notePath(id: string | number | undefined) {
    return notes.find((note) => note.path === id)?.path;
  }

  function dropParentOf(path: NotePath) {
    const parent = dropParents.get(path);

    return parent && (eligibleDropParents?.has(parent) ?? true) ? parent : undefined;
  }

  type DragEvents = ComponentProps<typeof DragDropProvider>;

  const onDragStart: DragEvents["onDragStart"] = ({ operation }) => {
    source = notePath(operation.source?.id);
    const focused = document.activeElement;
    focusedPath =
      focused instanceof HTMLButtonElement && rail?.contains(focused)
        ? notePath(focused.dataset.railNote)
        : undefined;
  };

  const onDragOver: DragEvents["onDragOver"] = ({ operation }) => {
    const over = notePath(operation.target?.id);
    target = over && dropParentOf(over) ? over : undefined;
  };

  const onDragEnd: DragEvents["onDragEnd"] = ({ canceled, operation }) => {
    const child = source;
    const over = notePath(operation.target?.id);
    const parent = over && dropParentOf(over);
    source = undefined;
    target = undefined;

    if (!canceled && child && parent && child !== over) {
      onParentDrop?.(child, parent);
    }
  };

  function focusNote(path: NotePath) {
    const button = Array.from(
      rail?.querySelectorAll<HTMLButtonElement>("button[data-rail-note]") ?? [],
    ).find((button) => button.dataset.railNote === path);

    button?.focus({ preventScroll: true });
  }

  $effect.pre(() => {
    const choosing = !!choosingParentFor;
    const nav = rail;

    if (!nav) return;

    if (choosing) {
      originalScroll = nav.scrollTop;
      void tick().then(() => {
        (nav.querySelector<HTMLButtonElement>('button[aria-current="true"]') ?? nav).focus();
      });
    } else {
      void tick().then(() => {
        nav.scrollTop = originalScroll;
      });
    }
  });

  $effect(() => {
    // Regrouping can replace a row's DOM when it changes lists.
    const rendered = groups;
    const path = focusedPath;

    if (path && rendered.length && document.activeElement === document.body) focusNote(path);
    focusedPath = undefined;
  });

  function moveBetweenNotes(event: KeyboardEvent) {
    const target = event.target;

    const path =
      target instanceof HTMLButtonElement
        ? (target.dataset.railNote ?? target.dataset.railNoteActions)
        : undefined;

    if (!path && target !== rail) return;

    const buttons = Array.from(
      rail?.querySelectorAll<HTMLButtonElement>("button[data-rail-note]") ?? [],
    );

    const index = buttons.findIndex((button) => button.dataset.railNote === path);

    const directions = new Map([
      ["ArrowUp", index < 0 ? buttons.length - 1 : index - 1],
      ["ArrowDown", index + 1],
      ["Home", 0],
      ["End", buttons.length - 1],
    ]);

    const next = directions.get(event.key);

    if (next !== undefined) {
      event.preventDefault();
      buttons[Math.max(0, Math.min(next, buttons.length - 1))]?.focus();
    }
  }

  function confirmParent(event: KeyboardEvent, path: NotePath) {
    if (event.key !== "Enter") return;

    event.preventDefault();

    if (!event.repeat) onParentSelect?.(path);
  }
</script>

<DragDropProvider {sensors} {onDragStart} {onDragOver} {onDragEnd}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (the chooser focuses the navigation landmark before the first choice) -->
  <nav
    {id}
    {hidden}
    aria-label="Campaign notes"
    bind:this={rail}
    tabindex="-1"
    onkeydown={moveBetweenNotes}
  >
    {#if child && parentLabel}
      <section>
        <h2>{noteTypeLabel(child.properties.type)}</h2>
        <p>{child.title}</p>
      </section>
      <section>
        <h2>{parentLabel}s</h2>
        {#if choices.length}
          <ul>
            {#each choices as choice (choice.path)}
              <li>
                <button
                  class="rail-note"
                  type="button"
                  data-rail-note={choice.path}
                  aria-current={currentParent?.kind === "resolved" &&
                  currentParent.path === choice.path
                    ? "true"
                    : undefined}
                  onkeydown={(event) => confirmParent(event, choice.path)}
                  onclick={() => onParentSelect?.(choice.path)}>{choice.title}</button
                >
              </li>
            {/each}
          </ul>
        {:else}
          <p>No available parent {parentLabel}s</p>
        {/if}
      </section>
    {:else}
      {#each groups as group (noteFolder(group.rows[0].note.path))}
        <section>
          <h2>{group.label}</h2>
          <ul>
            {#each group.rows as { note, parent, depth } (note.path)}
              <li style:--depth={depth}>
                {@render row(note, parent)}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
      {@render afterNotes?.()}
    {/if}
  </nav>

  <DragOverlay dropAnimation={null}>
    {#snippet children(draggable)}
      <div class="drag-overlay" aria-hidden="true">
        {notes.find((note) => note.path === draggable.id)?.title}
      </div>
    {/snippet}
  </DragOverlay>
</DragDropProvider>

{#snippet row(note: NoteEntry, parent?: NoteEntry)}
  <NoteRailRow
    {note}
    current={current === note.path}
    draggable={!!onParentDrop && draggablePaths.has(note.path)}
    dropParent={onParentDrop ? dropParentOf(note.path) : undefined}
    parent={parent && parentIndex.noteAt(parent.path)}
    {source}
    {target}
    {destination}
    {onSelect}
    {onDelete}
    {onRename}
  />
{/snippet}

<style>
  nav {
    background: var(--rail);
    min-height: 0;
    overflow: auto;
    padding: 40px 12px 44px;
    scrollbar-width: thin;
    width: 100%;
  }

  nav:focus {
    outline: none;
  }

  @media (width < 840px) {
    nav {
      padding-top: 20px;
    }
  }

  section + section {
    margin-top: 20px;
  }

  h2 {
    color: var(--secondary);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.4;
    margin: 0 8px 4px;
    overflow-wrap: anywhere;
  }

  p {
    color: var(--secondary);
    margin: 0;
    padding: 5px 8px;
    overflow-wrap: anywhere;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    padding-inline-start: min(calc(var(--depth, 0) * 14px), 35%);
  }

  nav :global(.rail-note) {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--ink);
    cursor: pointer;
    display: block;
    font: inherit;
    min-height: 30px;
    overflow: hidden;
    padding: 5px 8px;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
    width: 100%;
  }

  nav :global(.rail-note:hover) {
    background: var(--hover);
  }

  nav :global(.rail-note:focus-visible) {
    background: var(--selection);
    text-decoration: underline;
  }

  nav :global(.rail-note[aria-current="true"]) {
    background: var(--selection);
    font-weight: 600;
  }

  .drag-overlay {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    box-shadow: 0 4px 12px rgb(0 0 0 / 28%);
    color: var(--ink);
    overflow: hidden;
    padding: 5px 8px;
    pointer-events: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
