<script lang="ts">
  import { ContextMenu } from "bits-ui";
  import { Ellipsis } from "@lucide/svelte";
  import { pointerIntersection } from "@dnd-kit/collision";
  import { createDraggable, createDroppable } from "@dnd-kit/svelte";
  import type { NoteEntry, NotePath } from "../../workspace/campaign-workspace";

  let {
    note,
    current,
    draggable,
    dropParent,
    source,
    target,
    destination,
    onSelect,
    onDelete,
    onRename,
  }: {
    note: NoteEntry;
    current: boolean;
    draggable: boolean;
    dropParent?: NotePath;
    source?: NotePath;
    target?: NotePath;
    destination?: NotePath;
    onSelect: (path: NotePath) => void;
    onDelete?: (path: NotePath, origin: HTMLButtonElement) => void;
    onRename?: (path: NotePath) => boolean;
  } = $props();

  const drag = createDraggable({
    get id() {
      return note.path;
    },
    get disabled() {
      return !draggable;
    },
  });

  const drop = createDroppable({
    collisionDetector: pointerIntersection,
    get id() {
      return note.path;
    },
    get disabled() {
      return !dropParent || note.path === source;
    },
  });

  let button: HTMLButtonElement;
  let menuOpen = $state(false);
  let handingOffFocus = false;

  function deleteFromKeyboard(event: KeyboardEvent) {
    if (!onDelete) return;

    if (event.key !== "Backspace") return;

    if (["Alt", "Control", "Meta", "Shift"].some((key) => event.getModifierState(key))) return;

    event.preventDefault();
    event.stopPropagation();

    if (!event.repeat) onDelete(note.path, button);
  }

  function openMenuOnSecondaryClick(event: PointerEvent) {
    if ((!onDelete && !onRename) || event.button !== 2 || menuOpen) return;

    // WKWebView can deliver secondary pointer events without a contextmenu event.
    openMenuAt(event.clientX, event.clientY);
  }

  function openMenuAt(clientX: number, clientY: number) {
    button.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX,
        clientY,
      }),
    );
  }

  function openActions(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const anchor = event.currentTarget.getBoundingClientRect();
    openMenuAt(anchor.left, anchor.bottom);
  }
</script>

{#snippet row(trigger = {})}
  <button
    {...trigger}
    bind:this={button}
    type="button"
    {@attach drag.attach}
    {@attach drop.attach}
    class="rail-note"
    class:draggable
    class:dragging={drag.isDragSource}
    class:drop-target={target === note.path}
    class:destination={destination === note.path}
    data-rail-note={note.path}
    aria-current={current ? "true" : undefined}
    aria-keyshortcuts={onDelete ? "Backspace" : undefined}
    onclick={() => onSelect(note.path)}
    onkeydown={deleteFromKeyboard}
    onpointerupcapture={openMenuOnSecondaryClick}
  >
    {note.title}
  </button>
{/snippet}

{#snippet menu()}
  <ContextMenu.Root bind:open={menuOpen}>
    <ContextMenu.Trigger tabindex={0}>
      {#snippet child({ props })}
        {@render row(props)}
      {/snippet}
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content
        class="note-row-menu"
        onCloseAutoFocus={(event) => {
          if (handingOffFocus) event.preventDefault();
          handingOffFocus = false;
        }}
      >
        {#if onRename}
          <ContextMenu.Item
            class="note-row-action"
            onSelect={() => {
              handingOffFocus = onRename?.(note.path) ?? false;
            }}>Rename Note…</ContextMenu.Item
          >
        {/if}
        {#if onDelete}
          <ContextMenu.Item
            class="note-row-action note-row-delete"
            onSelect={() => {
              handingOffFocus = true;
              onDelete?.(note.path, button);
            }}>Delete</ContextMenu.Item
          >
        {/if}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
{/snippet}

{#if onRename}
  <div class="note-actions">
    {@render menu()}
    <button
      type="button"
      class="more"
      data-rail-note-actions={note.path}
      aria-label={`Actions for ${note.title}`}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onclick={openActions}><Ellipsis size={15} aria-hidden="true" /></button
    >
  </div>
{:else if onDelete}
  {@render menu()}
{:else}
  {@render row()}
{/if}

<style>
  .note-actions {
    position: relative;
  }

  .note-actions .rail-note {
    padding-inline-end: 30px;
  }

  .more {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    display: flex;
    inset: 2px 2px 2px auto;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
    position: absolute;
    width: 26px;
  }

  .note-actions:hover .more,
  .note-actions:has(:focus-visible) .more,
  .more[aria-expanded="true"] {
    opacity: 1;
    pointer-events: auto;
  }

  .more:hover {
    background: var(--hover);
    color: var(--ink);
  }

  :global(.note-row-menu) {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    box-shadow: 0 6px 20px rgb(0 0 0 / 28%);
    min-width: 130px;
    padding: 4px;
    z-index: 20;
  }

  :global(.note-row-action) {
    border-radius: var(--control-radius);
    color: var(--ink);
    cursor: default;
    padding: 5px 8px;
  }

  :global(.note-row-delete) {
    color: var(--danger);
  }

  :global(.note-row-action[data-highlighted]) {
    background: var(--selection);
  }

  .draggable {
    touch-action: none;
  }

  .dragging {
    opacity: 0.55;
  }

  .rail-note.drop-target,
  .rail-note.destination {
    background: var(--selection);
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
</style>
