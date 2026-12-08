<script lang="ts">
  import { ContextMenu } from "bits-ui";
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

  function openMenuOnSecondaryClick(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
    if (!onDelete) return;

    if (event.button !== 2) return;

    if (menuOpen) return;

    // WKWebView can deliver secondary pointer events without a contextmenu event.
    event.currentTarget.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: event.button,
        clientX: event.clientX,
        clientY: event.clientY,
      }),
    );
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

{#if onDelete}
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
        <ContextMenu.Item
          class="note-row-delete"
          onSelect={() => {
            handingOffFocus = true;
            onDelete?.(note.path, button);
          }}>Delete</ContextMenu.Item
        >
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
{:else}
  {@render row()}
{/if}

<style>
  :global(.note-row-menu) {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    box-shadow: 0 6px 20px rgb(0 0 0 / 28%);
    min-width: 130px;
    padding: 4px;
    z-index: 20;
  }

  :global(.note-row-delete) {
    border-radius: var(--control-radius);
    color: var(--danger);
    cursor: default;
    padding: 5px 8px;
  }

  :global(.note-row-delete[data-highlighted]) {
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
