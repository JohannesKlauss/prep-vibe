<script lang="ts">
  import { pointerIntersection } from "@dnd-kit/collision";
  import { createDraggable, createDroppable } from "@dnd-kit/svelte";
  import type { NoteEntry, NotePath } from "./campaign-workspace";

  let {
    note,
    current,
    draggable,
    dropParent,
    source,
    target,
    destination,
    onSelect,
  }: {
    note: NoteEntry;
    current: boolean;
    draggable: boolean;
    dropParent?: NotePath;
    source?: NotePath;
    target?: NotePath;
    destination?: NotePath;
    onSelect: (path: NotePath) => void;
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
</script>

<button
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
  title={note.path}
  onclick={() => onSelect(note.path)}
>
  {note.title}
</button>

<style>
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
