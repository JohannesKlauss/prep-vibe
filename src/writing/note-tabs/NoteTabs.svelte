<script lang="ts">
  import { Tabs } from "bits-ui";
  import type { NoteEntry } from "../../workspace/campaign-workspace";
  import { pdfTitle } from "../../workspace/campaign-pdf-store";
  import type { DocumentRef, DocumentTab, TabId } from "./tab-transitions";

  type Props = {
    prefix: string;
    tabs: readonly DocumentTab[];
    notes: readonly NoteEntry[];
    commandHeld: boolean;
    active: TabId | undefined;
    onActivate: (tab: TabId) => void;
    onClose: (tab: TabId) => void;
  };

  let { prefix, tabs, active, notes, commandHeld, onActivate, onClose }: Props = $props();
  let tabList = $state<HTMLDivElement | null>(null);

  function reveal(tab: HTMLElement, list: HTMLDivElement) {
    const bounds = list.getBoundingClientRect();
    const card = tab.getBoundingClientRect();

    if (card.width > bounds.width || card.left < bounds.left) {
      list.scrollLeft += card.left - bounds.left;
    } else if (card.right > bounds.right) {
      list.scrollLeft += card.right - bounds.right;
    }
  }

  $effect(() => {
    const tab = document.getElementById(`${prefix}-tab-${active}`);

    if (tab && tabList) {
      reveal(tab, tabList);
    }
  });

  function hasModifiers(event: KeyboardEvent) {
    return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
  }

  function documentTitle(document: DocumentRef) {
    return document.kind === "note"
      ? (notes.find(({ path }) => path === document.path)?.title ?? document.path)
      : pdfTitle(document.name);
  }
</script>

<Tabs.List aria-label="Open documents" bind:ref={tabList}>
  {#snippet child({ props: listProps })}
    <div {...listProps} class="tabs" class:command-held={commandHeld}>
      {#each tabs as tab, index (tab.id)}
        {@const title = documentTitle(tab.document)}
        <div class="tab-card">
          <Tabs.Trigger value={tab.id} id={`${prefix}-tab-${tab.id}`}>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                class="tab"
                aria-keyshortcuts={`Meta+${index + 1}`}
                {title}
                onclick={(event) => {
                  if (tab.id === active) onActivate(tab.id);
                  else if (typeof props.onclick === "function") props.onclick(event);
                }}
                onkeydown={(event) => {
                  if (event.key === " ") return;

                  if (hasModifiers(event) || event.isComposing) return;

                  if (tab.id === active && event.key === "Enter") {
                    event.preventDefault();
                    onActivate(tab.id);
                  } else if (typeof props.onkeydown === "function") {
                    props.onkeydown(event);
                  }
                }}
              >
                <span class="tab-label">{title}</span>
                <span class="tab-number" aria-hidden="true">{index + 1}</span>
              </button>
            {/snippet}
          </Tabs.Trigger>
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
  {/snippet}
</Tabs.List>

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
