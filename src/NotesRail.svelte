<script lang="ts">
  import { groupNotes, type NoteEntry, type NotePath } from "./campaign-workspace";

  type Props = {
    id?: string;
    hidden?: boolean;
    notes: readonly NoteEntry[];
    current?: NotePath;
    onSelect: (path: NotePath) => void;
  };

  let { id, hidden = false, notes, current, onSelect }: Props = $props();
  const groups = $derived(groupNotes(notes));

  let rail = $state<HTMLElement>();

  function moveBetweenNotes(event: KeyboardEvent) {
    const target = event.target;

    if (!(target instanceof HTMLButtonElement)) {
      return;
    }

    const buttons = Array.from(rail?.querySelectorAll("button") ?? []);
    const index = buttons.indexOf(target);

    const directions = new Map([
      ["ArrowUp", index - 1],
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
</script>

<nav {id} {hidden} aria-label="Campaign notes" bind:this={rail}>
  {#each groups as group (group.notes[0].path)}
    <section>
      <h2>{group.label}</h2>
      <ul>
        {#each group.notes as note (note.path)}
          <li>
            <button
              type="button"
              aria-current={current === note.path ? "true" : undefined}
              title={note.path}
              onkeydown={moveBetweenNotes}
              onclick={() => onSelect(note.path)}
            >
              {note.title}
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</nav>

<style>
  nav {
    background: var(--rail);
    border-inline-end: 1px solid var(--divider);
    min-height: 0;
    overflow: auto;
    padding: 40px 12px 44px;
    scrollbar-width: thin;
    width: var(--rail-width);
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

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  button {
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

  button:hover {
    background: var(--hover);
  }

  button[aria-current="true"] {
    background: var(--selection);
    font-weight: 600;
  }
</style>
