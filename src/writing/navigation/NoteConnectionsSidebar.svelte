<script lang="ts">
  import type { NotePath } from "../../workspace/campaign-workspace";
  import type { NoteConnections } from "./note-connections";

  const sections = [
    { direction: "outgoing", label: "Links to" },
    { direction: "incoming", label: "Linked from" },
  ] as const;

  let {
    connections,
    openNote,
  }: {
    connections: NoteConnections;
    openNote: (path: NotePath) => void;
  } = $props();

  const visible = $derived(sections.filter(({ direction }) => connections[direction].length));
</script>

{#if visible.length}
  <aside aria-label="Note connections">
    {#each visible as { direction, label } (direction)}
      <section>
        <h2>{label}<span aria-hidden="true">{connections[direction].length}</span></h2>
        <ul>
          {#each connections[direction] as { path, title } (path)}
            <li>
              <button
                type="button"
                aria-label={`Open ${title}`}
                title={path}
                onclick={() => openNote(path)}
              >
                {title}
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </aside>
{/if}

<style>
  aside {
    color: var(--ink);
    flex: 0 0 clamp(224px, 22vw, 296px);
    font: 13px/1.4 var(--chrome-family);
    margin-block-end: 48px;
    min-width: 0;
    overflow: auto;
    padding: var(--editor-top) 14px 0;
  }

  h2 {
    align-items: center;
    color: var(--secondary);
    display: flex;
    font: 600 13px/1.4 var(--chrome-family);
    justify-content: space-between;
    margin: 0 8px 4px;
    min-height: 23px;
  }

  h2 span {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }

  section + section {
    border-block-start: 1px solid color-mix(in srgb, var(--divider) 72%, transparent);
    margin-block-start: 12px;
    padding-block-start: 10px;
  }

  ul {
    display: grid;
    gap: 2px;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  button {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: inherit;
    cursor: pointer;
    font: inherit;
    overflow-wrap: anywhere;
    padding: 6px 8px;
    text-align: start;
    width: 100%;
  }

  button:hover {
    background: var(--hover);
  }

  button:focus-visible {
    outline: 1px solid var(--focus);
    outline-offset: -1px;
  }

  @media (width < 640px) {
    aside {
      flex-basis: min(42%, 224px);
      margin-block-end: 80px;
      padding-inline: 8px;
    }
  }
</style>
