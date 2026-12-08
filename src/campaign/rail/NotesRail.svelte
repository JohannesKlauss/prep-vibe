<script lang="ts">
  import { DragDropProvider, DragOverlay, PointerSensor } from "@dnd-kit/svelte";
  import { tick, type ComponentProps } from "svelte";
  import {
    compareNotes,
    type NoteEntry,
    type NotePath,
    type TypedNoteEntry,
  } from "../../workspace/campaign-workspace";
  import { groupNotesWithRooms } from "../room-parents/room-parent";
  import NoteRailRow from "./NoteRailRow.svelte";

  type Props = {
    id?: string;
    hidden?: boolean;
    notes: readonly TypedNoteEntry[];
    current?: NotePath;
    parentRoom?: NotePath;
    onSelect: (path: NotePath) => void;
    onDelete?: (path: NotePath, origin: HTMLButtonElement) => void;
    onParentSelect?: (path: NotePath) => void;
    onParentDrop?: (room: NotePath, parent: NotePath) => void;
  };

  let {
    id,
    hidden = false,
    notes,
    current,
    parentRoom,
    onSelect,
    onDelete,
    onParentSelect,
    onParentDrop,
  }: Props = $props();

  const groups = $derived(groupNotesWithRooms(notes));

  const locations = $derived(
    notes.filter((note) => note.properties.type === "location").sort(compareNotes),
  );

  const room = $derived(notes.find((note) => note.path === parentRoom));

  const dropParents = $derived.by(() => {
    const parents = new Map<NotePath, NotePath>();

    for (const { path } of locations) parents.set(path, path);

    for (const { notes } of groups) {
      for (const { note, rooms } of notes) {
        for (const room of rooms) parents.set(room.path, note.path);
      }
    }

    return parents;
  });

  const roomPaths = $derived(
    new Set(notes.filter((note) => note.properties.type === "room").map((note) => note.path)),
  );

  const sensors = [PointerSensor];
  let rail = $state<HTMLElement>();
  let source = $state<NotePath>();
  let target = $state<NotePath>();
  let focusedPath: NotePath | undefined;
  const destination = $derived(target && dropParents.get(target));
  let originalScroll = 0;

  function noteFolder(path: NotePath) {
    return path.slice(0, Math.max(0, path.lastIndexOf("/")));
  }

  function notePath(id: string | number | undefined) {
    return notes.find((note) => note.path === id)?.path;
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
    target = notePath(operation.target?.id);
  };

  const onDragEnd: DragEvents["onDragEnd"] = ({ canceled, operation }) => {
    const room = source;
    const over = notePath(operation.target?.id);
    const parent = over && dropParents.get(over);
    source = undefined;
    target = undefined;

    if (!canceled && room && parent && room !== over) {
      onParentDrop?.(room, parent);
    }
  };

  function focusNote(path: NotePath) {
    const button = Array.from(
      rail?.querySelectorAll<HTMLButtonElement>("button[data-rail-note]") ?? [],
    ).find((button) => button.dataset.railNote === path);

    button?.focus({ preventScroll: true });
  }

  $effect.pre(() => {
    const choosing = !!parentRoom;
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
    if (!(event.target instanceof HTMLButtonElement) && event.target !== rail) return;

    const buttons = Array.from(
      rail?.querySelectorAll<HTMLButtonElement>("button[data-rail-note]") ?? [],
    );

    const index = buttons.findIndex((button) => button === event.target);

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
    {#if room}
      <section>
        <h2>Room</h2>
        <p>{room.title}</p>
      </section>
      <section>
        <h2>Locations</h2>
        {#if locations.length}
          <ul>
            {#each locations as location (location.path)}
              <li>
                <button
                  class="rail-note"
                  type="button"
                  data-rail-note={location.path}
                  aria-current={dropParents.get(room.path) === location.path ? "true" : undefined}
                  onkeydown={(event) => confirmParent(event, location.path)}
                  onclick={() => onParentSelect?.(location.path)}>{location.title}</button
                >
              </li>
            {/each}
          </ul>
        {:else}
          <p>No Locations in this campaign</p>
        {/if}
      </section>
    {:else}
      {#each groups as group (noteFolder(group.notes[0].note.path))}
        <section>
          <h2>{group.label}</h2>
          <ul>
            {#each group.notes as { note, rooms } (note.path)}
              <li>
                {@render row(note)}
                {#if rooms.length}
                  <ul class="rooms" aria-label={`Rooms in ${note.title}`}>
                    {#each rooms as room (room.path)}
                      <li>{@render row(room)}</li>
                    {/each}
                  </ul>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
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

{#snippet row(note: NoteEntry)}
  <NoteRailRow
    {note}
    current={current === note.path}
    draggable={!!onParentDrop && roomPaths.has(note.path)}
    dropParent={onParentDrop ? dropParents.get(note.path) : undefined}
    {source}
    {target}
    {destination}
    {onSelect}
    {onDelete}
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

  .rooms {
    padding-inline-start: 14px;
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
