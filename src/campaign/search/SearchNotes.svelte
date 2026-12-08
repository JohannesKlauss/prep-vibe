<script lang="ts">
  import { Option } from "byenull";
  import { onMount, tick } from "svelte";
  import type { CampaignTextSearch, TextSearchOutcome } from "./campaign-text-search";
  import type { Campaign } from "../../workspace/campaign-workspace";
  import { noteTypeLabel } from "../notes/note-properties";
  import {
    assignSearchShortcuts,
    parseSearchQuery,
    rankTitleMatches,
    type SearchRequestKey,
    type SearchResult,
    type SearchRow,
  } from "./note-search";
  import type { SourceRange } from "../../authoring/pfm/pfm";
  import { searchHighlights } from "./search-text-ranking";
  import { searchInputAction } from "./search-shortcuts";

  let {
    campaign,
    textSearch,
    sourceGeneration,
    commandModifier,
    onOpen,
    onDismiss,
  }: {
    campaign: Campaign;
    textSearch: CampaignTextSearch;
    sourceGeneration: number;
    commandModifier: "⌘" | "Ctrl+";
    onOpen: (result: SearchResult) => void;
    onDismiss: () => void;
  } = $props();

  const id = $props.id();
  let input: HTMLInputElement;
  let list: HTMLDivElement;
  let value = $state("");
  let queryId = $state(0);
  let selected = $state(0);
  let completed = $state.raw<{ key: SearchRequestKey; outcome: TextSearchOutcome }>();
  const parsed = $derived(parseSearchQuery(value));
  const query = $derived(Option.isSome(parsed) ? parsed.value : undefined);

  const request: SearchRequestKey = $derived({
    workspace: campaign.workspace,
    queryId,
    sourceGeneration,
  });

  const titles = $derived(query ? rankTitleMatches(query, campaign.notes) : []);

  const outcome = $derived(
    completed && completed.key === request
      ? completed.outcome
      : query && textSearch.cached(campaign, query),
  );

  const rows = $derived(assignSearchShortcuts([...titles, ...(outcome?.results ?? [])]));
  const active = $derived(rows.length ? Math.min(selected, rows.length - 1) : undefined);

  const status = $derived.by(() => {
    if (!query) return "";

    if (outcome?.unreadable.length) return "Some notes couldn’t be searched.";

    if (rows.length) return "";

    return outcome ? "No results" : "Searching notes…";
  });

  onMount(() => input.focus({ preventScroll: true }));

  $effect(() => {
    const key = request;
    const search = query;
    const catalog = campaign;

    if (!search?.words.length || textSearch.hasCorpus(catalog)) return;

    const controller = new AbortController();
    const { signal } = controller;

    void textSearch.search(catalog, search, signal).then((outcome) => {
      if (!signal.aborted && request === key && campaign === catalog) {
        completed = { key, outcome };
      }
    });

    return () => controller.abort();
  });

  function optionId(position: number) {
    return `${id}-search-${position}`;
  }

  function parts(text: string, highlights: readonly SourceRange[]) {
    const parts: { text: string; match: boolean }[] = [];
    let end = 0;

    for (const { fromUtf16, toUtf16 } of highlights) {
      if (fromUtf16 > end) parts.push({ text: text.slice(end, fromUtf16), match: false });

      if (toUtf16 > end) {
        parts.push({ text: text.slice(Math.max(fromUtf16, end), toUtf16), match: true });
        end = toUtf16;
      }
    }

    parts.push({ text: text.slice(end), match: false });

    return parts;
  }

  async function move(step: number) {
    if (active === undefined) return;

    selected = Math.max(0, Math.min(active + step, rows.length - 1));
    await tick();
    document.getElementById(optionId(selected))?.scrollIntoView({ block: "nearest" });
  }

  function onInput(event: Event & { currentTarget: HTMLInputElement }) {
    value = event.currentTarget.value;
    queryId += 1;
    selected = 0;
    list.scrollTop = 0;
  }

  const actions = {
    up: () => void move(-1),
    down: () => void move(1),
    dismiss: () => onDismiss(),
    select: () => (active === undefined ? undefined : onOpen(rows[active].result)),
    consume: () => undefined,
  };

  function handleKey(event: KeyboardEvent) {
    event.stopPropagation();
    const action = searchInputAction(event, commandModifier === "⌘");

    if (!action) return;

    event.preventDefault();

    if (action.kind === "shortcut") {
      const row = rows.find((row) => row.shortcut === action.digit);

      if (row) onOpen(row.result);
    } else {
      actions[action.kind]();
    }
  }
</script>

{#snippet highlighted(text: string, highlights: readonly SourceRange[])}
  {#each parts(text, highlights) as part}
    {#if part.match}<mark>{part.text}</mark>{:else}{part.text}{/if}
  {/each}
{/snippet}

{#snippet group(label: string, options: readonly SearchRow[], offset: number)}
  <div class="group" role="group" aria-label={label}>
    <div class="group-label" aria-hidden="true">{label}</div>
    {#each options as { result, shortcut }, index (`${result.kind}:${result.note.path}`)}
      {@const position = offset + index}
      <button
        id={optionId(position)}
        class="result"
        type="button"
        role="option"
        aria-selected={position === active}
        aria-keyshortcuts={`${commandModifier === "⌘" ? "Meta" : "Control"}+${shortcut}`}
        tabindex="-1"
        onmousedown={(event) => event.preventDefault()}
        onclick={() => onOpen(result)}
      >
        <kbd aria-hidden="true">{commandModifier}{shortcut}</kbd>
        <span class="result-heading">
          <span class="title" title={result.note.title}>
            {@render highlighted(
              result.note.title,
              searchHighlights(result.note.title, query?.words ?? []),
            )}
          </span>
          <span class="type">{noteTypeLabel(result.note.properties.type) ?? "General"}</span>
        </span>
        {#if result.kind === "text"}
          <span class="excerpts">
            {#each result.excerpts as excerpt}
              <span class="excerpt" title={excerpt.text}
                >{@render highlighted(excerpt.text, excerpt.highlights)}</span
              >
            {/each}
          </span>
        {/if}
      </button>
    {/each}
  </div>
{/snippet}

<div
  class="search"
  class:has-query={query}
  style:--shortcut-width={commandModifier === "⌘" ? "24px" : "36px"}
  role="dialog"
  aria-label="Search Notes"
  aria-modal="true"
>
  <div class="panel">
    <div
      bind:this={list}
      id={`${id}-results`}
      class="results"
      role="listbox"
      aria-label="Search results"
      aria-busy={!!query && !outcome}
      hidden={!rows.length}
    >
      {#if titles.length}{@render group("Notes", rows.slice(0, titles.length), 0)}{/if}
      {#if rows.length > titles.length}{@render group(
          "content",
          rows.slice(titles.length),
          titles.length,
        )}{/if}
    </div>
    {#if status}
      <div class="status" role="status">{status}</div>
    {/if}
    <div class="field">
      <span class="magnifier" aria-hidden="true"></span>
      <input
        bind:this={input}
        aria-label="Search Notes"
        role="combobox"
        aria-controls={`${id}-results`}
        aria-expanded={rows.length > 0}
        aria-activedescendant={active === undefined ? undefined : optionId(active)}
        aria-autocomplete="list"
        autocomplete="off"
        spellcheck="false"
        placeholder="search everything..."
        oninput={onInput}
        onkeydown={handleKey}
      />
    </div>
  </div>
</div>

<style>
  .search {
    --search-feather: 84px;
    --search-reveal: 180ms cubic-bezier(0.2, 0.75, 0.32, 1);
    bottom: 0;
    display: flex;
    flex-direction: column;
    inset-inline: 0;
    max-height: 100%;
    pointer-events: none;
    position: absolute;
  }

  .search::before {
    backdrop-filter: blur(7px);
    background: color-mix(in srgb, var(--canvas) 82%, transparent);
    content: "";
    inset: calc(-1 * var(--search-feather)) 0 0;
    mask-image: linear-gradient(transparent, black var(--search-feather));
    opacity: 0;
    position: absolute;
    transition: opacity var(--search-reveal);
  }

  .search.has-query::before {
    opacity: 1;
  }

  .panel {
    color: var(--ink);
    display: flex;
    flex-direction: column;
    margin-inline: auto;
    max-width: 652px;
    min-height: 0;
    padding: 0 12px 12px;
    position: relative;
    width: calc(100% - 2 * max(4px, var(--editor-gutter) - 16px));
  }

  .results {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 4px 2px 8px;
    pointer-events: auto;
    scrollbar-color: var(--divider) transparent;
    scrollbar-width: thin;
  }

  .results:not([hidden]),
  .status {
    animation: reveal var(--search-reveal) both;
  }

  .group + .group {
    margin-top: 12px;
  }

  .group-label {
    color: var(--secondary);
    font-size: 11px;
    font-weight: 600;
    padding: 4px 12px 5px;
  }

  .result {
    align-items: baseline;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: inherit;
    cursor: pointer;
    display: grid;
    font: inherit;
    gap: 2px 8px;
    grid-template-columns: var(--shortcut-width) minmax(0, 1fr);
    padding: 7px 12px;
    text-align: start;
    width: 100%;
  }

  .result:hover {
    background: var(--hover);
  }

  .result[aria-selected="true"] {
    background: var(--selection);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);
  }

  .result-heading {
    align-items: baseline;
    display: flex;
    gap: 8px;
    min-width: 0;
  }

  .title,
  .excerpt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title {
    font-weight: 600;
  }

  mark {
    background: color-mix(in srgb, var(--accent) 25%, transparent);
    border-radius: 2px;
    color: var(--ink);
  }

  .type {
    color: var(--secondary);
    flex: none;
    font-size: 11px;
    white-space: nowrap;
  }

  kbd {
    color: var(--secondary);
    font: 600 11px/1.4 var(--chrome-family);
    font-variant-numeric: tabular-nums;
  }

  [aria-selected="true"] kbd {
    color: var(--focus);
  }

  .excerpts {
    color: var(--secondary);
    display: grid;
    font: 12px/1.5 var(--chrome-family);
    grid-column: 2;
    min-width: 0;
  }

  .status {
    color: var(--secondary);
    flex: none;
    padding: 7px 14px 12px;
    pointer-events: auto;
  }

  .field {
    align-items: center;
    background: color-mix(in srgb, var(--elevated) 64%, var(--canvas));
    border-radius: 6px;
    display: flex;
    flex: none;
    gap: 13px;
    min-height: 47px;
    padding-inline: 14px;
    pointer-events: auto;
  }

  .has-query .field {
    background: transparent;
    border-radius: 0;
  }

  input {
    background: transparent;
    border: 0;
    caret-color: var(--focus);
    color: var(--ink);
    flex: 1;
    font: italic 400 17px/1.5 var(--prose-family);
    min-width: 0;
    padding: 8px 0;
  }

  input::placeholder {
    color: var(--secondary);
  }
  input::selection {
    background: var(--selection);
    color: var(--ink);
  }

  .magnifier {
    border: 1.5px solid currentColor;
    border-radius: 50%;
    color: var(--secondary);
    flex: 0 0 12px;
    height: 12px;
    position: relative;
  }

  .magnifier::after {
    background: currentColor;
    border-radius: 1px;
    bottom: -2px;
    content: "";
    height: 1.5px;
    position: absolute;
    right: -4px;
    transform: rotate(45deg);
    width: 5px;
  }

  @keyframes reveal {
    from {
      opacity: 0;
      transform: translateY(7px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @media (height < 600px) {
    .search {
      --search-feather: 30px;
    }

    .group + .group {
      margin-top: 8px;
    }

    .group-label {
      padding-block: 3px 4px;
    }

    .result {
      padding-block: 6px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .search::before {
      transition: none;
    }
    .results:not([hidden]),
    .status {
      animation: none;
    }
  }
</style>
