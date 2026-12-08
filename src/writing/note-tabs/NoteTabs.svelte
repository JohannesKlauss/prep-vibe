<script lang="ts">
  import type { NoteEntry } from "../../workspace/campaign-workspace";
  import type { NoteTab, TabId } from "./tab-transitions";

  type Props = {
    prefix: string;
    tabs: readonly NoteTab[];
    active: TabId | undefined;
    notes: readonly NoteEntry[];
    commandHeld: boolean;
    onActivate: (tab: TabId) => void;
    onClose: (tab: TabId) => void;
  };

  let { prefix, tabs, active, notes, commandHeld, onActivate, onClose }: Props = $props();
  let tabList: HTMLDivElement;

  function reveal(tab: HTMLElement) {
    const bounds = tabList.getBoundingClientRect();
    const card = tab.getBoundingClientRect();

    if (card.width > bounds.width || card.left < bounds.left) {
      tabList.scrollLeft += card.left - bounds.left;
    } else if (card.right > bounds.right) {
      tabList.scrollLeft += card.right - bounds.right;
    }
  }

  $effect(() => {
    const tab = document.getElementById(`${prefix}-tab-${active}`);

    if (tab && tabList) {
      reveal(tab);
    }
  });

  function arrowStep(key: string) {
    if (key === "ArrowRight") return 1;

    return key === "ArrowLeft" ? -1 : 0;
  }

  function hasModifiers(event: KeyboardEvent) {
    return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
  }

  function navigate(event: KeyboardEvent, index: number) {
    const step = arrowStep(event.key);

    if (!step || hasModifiers(event)) {
      return;
    }

    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    document.getElementById(`${prefix}-tab-${next.id}`)?.focus();
  }
</script>

<div
  class="tabs"
  class:command-held={commandHeld}
  role="tablist"
  aria-label="Open notes"
  bind:this={tabList}
>
  {#each tabs as tab, index (tab.id)}
    {@const title = notes.find((note) => note.path === tab.path)?.title ?? tab.path}
    <div class="tab-card">
      <button
        type="button"
        role="tab"
        id={`${prefix}-tab-${tab.id}`}
        class="tab"
        aria-selected={tab.id === active}
        aria-controls={`${prefix}-panel-${tab.id}`}
        aria-keyshortcuts={`Meta+${index + 1}`}
        tabindex={tab.id === active ? 0 : -1}
        {title}
        onkeydown={(event) => navigate(event, index)}
        onclick={() => onActivate(tab.id)}
      >
        <span class="tab-label">{title}</span>
        <span class="tab-number" aria-hidden="true">{index + 1}</span>
      </button>
      <button
        type="button"
        class="tab-close"
        aria-label={`Close ${title}`}
        tabindex="-1"
        onclick={() => onClose(tab.id)}
      ></button>
    </div>
  {/each}
</div>

<style>
  .tabs {
    align-items: center;
    display: flex;
    gap: 3px;
    min-width: 0;
    overflow-x: auto;
    padding-block: 4px;
    scrollbar-width: none;
  }

  .tab-card {
    border-radius: var(--control-radius);
    color: var(--secondary);
    display: flex;
    flex: none;
    min-width: 184px;
    position: relative;
  }

  .tab-card:hover {
    background: var(--hover);
    color: var(--ink);
  }

  .tab-card:has([aria-selected="true"]) {
    background: var(--selection);
    color: var(--ink);
    font-weight: 600;
  }

  button {
    background: transparent;
    border: 0;
    border-radius: inherit;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }

  .tab {
    align-items: center;
    display: flex;
    flex: 1;
    gap: 5px;
    height: 30px;
    min-width: 0;
    padding: 0 4px 0 9px;
    text-align: left;
  }

  .tab-label {
    max-width: 344px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tab:focus-visible {
    background: var(--hover);
    text-decoration: underline;
  }

  .tab-number {
    color: var(--ink);
    display: grid;
    flex: 0 0 22px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    height: 22px;
    margin-inline-start: auto;
    opacity: 0;
    place-items: center;
    transition: opacity 120ms ease-out;
  }

  .command-held .tab-number {
    opacity: 1;
  }

  .tab-close {
    border-radius: 4px;
    display: none;
    height: 22px;
    inset: 4px 4px auto auto;
    padding: 0;
    place-items: center;
    position: absolute;
    width: 22px;
  }

  .tabs:not(.command-held) .tab-card:hover .tab-close {
    display: grid;
  }

  .tab-close:hover {
    background: var(--divider);
  }

  .tab-close::before,
  .tab-close::after {
    background: currentColor;
    border-radius: 1px;
    content: "";
    height: 1px;
    position: absolute;
    transform: rotate(45deg);
    width: 9px;
  }

  .tab-close::after {
    transform: rotate(-45deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .tab-number {
      transition: none;
    }
  }
</style>
