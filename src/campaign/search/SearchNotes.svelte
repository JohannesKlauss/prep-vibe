<script lang="ts">
  import { Option } from "byenull";
  import { Command, Dialog } from "bits-ui";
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
  import { isComposingKey } from "../../writing/writing-shortcuts";
  import { searchInputOwnsKey, searchResultShortcut } from "./search-shortcuts";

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

  let input = $state<HTMLInputElement | null>(null);
  let value = $state("");
  let queryId = $state(0);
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

  const status = $derived.by(() => {
    if (!query) return "";

    if (outcome?.unreadable.length) return "Some notes couldn’t be searched.";

    if (rows.length) return "";

    return outcome ? "No results" : "Searching notes…";
  });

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

  function handleKey(event: KeyboardEvent) {
    if (event.key === "Escape") return;

    if (searchInputOwnsKey(event)) {
      event.stopPropagation();

      return;
    }

    const shortcut = searchResultShortcut(event, commandModifier === "⌘");
    const repeatedEnter = event.repeat && event.key === "Enter";

    if (!shortcut && !repeatedEnter) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.repeat) return;

    const row = rows.find((row) => row.shortcut === shortcut);

    if (row) onOpen(row.result);
  }
</script>

{#snippet highlighted(text: string, highlights: readonly SourceRange[])}
  {#each parts(text, highlights) as part}
    {#if part.match}<mark>{part.text}</mark>{:else}{part.text}{/if}
  {/each}
{/snippet}

{#snippet group(label: string, options: readonly SearchRow[])}
  <Command.Group value={label} class="group">
    <Command.GroupHeading class="group-label">{label}</Command.GroupHeading>
    <Command.GroupItems aria-label={label}>
      {#each options as { result, shortcut } (`${result.kind}:${result.note.path}`)}
        <Command.Item
          value={`${result.kind}:${result.note.path}`}
          class="result"
          aria-keyshortcuts={`${commandModifier === "⌘" ? "Meta" : "Control"}+${shortcut}`}
          onmousedown={(event) => event.preventDefault()}
          onSelect={() => onOpen(result)}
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
        </Command.Item>
      {/each}
    </Command.GroupItems>
  </Command.Group>
{/snippet}

<Dialog.Root
  open
  onOpenChange={(open) => {
    if (!open) onDismiss();
  }}
>
  <Dialog.Close aria-label="Dismiss Search Notes">
    {#snippet child({ props })}
      <button {...props} class="search-overlay" type="button" tabindex="-1"></button>
    {/snippet}
  </Dialog.Close>
  <Dialog.Content
    interactOutsideBehavior="ignore"
    onOpenAutoFocus={(event) => {
      event.preventDefault();
      input?.focus({ preventScroll: true });
    }}
    onCloseAutoFocus={(event) => event.preventDefault()}
    onEscapeKeydown={(event) => {
      if (event.repeat || isComposingKey(event)) event.preventDefault();
    }}
  >
    {#snippet child({ props })}
      <div
        {...props}
        class="search"
        class:has-query={query}
        style:--shortcut-width={commandModifier === "⌘" ? "24px" : "36px"}
        style:pointer-events="none"
      >
        <Dialog.Title class="search-title">Search Notes</Dialog.Title>
        <Command.Root
          class="panel"
          label="Search Notes"
          shouldFilter={false}
          vimBindings={false}
          disablePointerSelection
        >
          <Command.List
            class="results"
            aria-label="Search results"
            aria-busy={!!query && !outcome}
            hidden={!rows.length}
          >
            <Command.Viewport>
              {#if titles.length}{@render group("Notes", rows.slice(0, titles.length))}{/if}
              {#if rows.length > titles.length}{@render group(
                  "content",
                  rows.slice(titles.length),
                )}{/if}
            </Command.Viewport>
          </Command.List>
          {#if status}
            <div class="status" role="status">{status}</div>
          {/if}
          <div class="field">
            <span class="magnifier" aria-hidden="true"></span>
            <Command.Input
              bind:ref={input}
              bind:value
              aria-label="Search Notes"
              placeholder="search everything..."
              oninput={() => (queryId += 1)}
              onkeydown={handleKey}
            >
              {#snippet child({ props: inputProps })}
                <input {...inputProps} aria-expanded={rows.length > 0} bind:value />
              {/snippet}
            </Command.Input>
          </div>
        </Command.Root>
      </div>
    {/snippet}
  </Dialog.Content>
</Dialog.Root>

<style>
  .search-overlay {
    all: unset;
    inset: 0;
    pointer-events: auto;
    position: fixed;
    z-index: 24;
  }

  .search :global(.search-title) {
    clip-path: inset(50%);
    position: absolute;
    white-space: nowrap;
  }

  .search {
    --search-feather: 84px;
    --search-reveal: 180ms cubic-bezier(0.2, 0.75, 0.32, 1);
    bottom: 0;
    display: flex;
    flex-direction: column;
    inset-inline: var(--search-inline-start, 0px) 0;
    max-height: calc(100dvh - var(--window-title-bar-height, 0px));
    position: fixed;
    z-index: 25;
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

  .search :global(.panel) {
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

  .search :global(.results) {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 4px 2px 8px;
    pointer-events: auto;
    scrollbar-color: var(--divider) transparent;
    scrollbar-width: thin;
  }

  .search :global(.results:not([hidden])),
  .status {
    animation: reveal var(--search-reveal) both;
  }

  .search :global(.group + .group) {
    margin-top: 12px;
  }

  .search :global(.group-label) {
    color: var(--secondary);
    font-size: 11px;
    font-weight: 600;
    padding: 4px 12px 5px;
  }

  .search :global(.result) {
    align-items: baseline;
    border-radius: var(--control-radius);
    cursor: pointer;
    display: grid;
    gap: 2px 8px;
    grid-template-columns: var(--shortcut-width) minmax(0, 1fr);
    padding: 7px 12px;
    text-align: start;
  }

  .search :global(.result:hover) {
    background: var(--hover);
  }

  .search :global(.result[aria-selected="true"]) {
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

  :global(.result[aria-selected="true"]) kbd {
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

  .field input {
    background: transparent;
    border: 0;
    caret-color: var(--focus);
    color: var(--ink);
    flex: 1;
    font: italic 400 17px/1.5 var(--prose-family);
    min-width: 0;
    padding: 8px 0;
  }
  .field input::placeholder {
    color: var(--secondary);
  }
  .field input::selection {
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

    .search :global(.group + .group) {
      margin-top: 8px;
    }

    .search :global(.group-label) {
      padding-block: 3px 4px;
    }

    .search :global(.result) {
      padding-block: 6px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .search::before {
      transition: none;
    }
    .search :global(.results:not([hidden])),
    .status {
      animation: none;
    }
  }
</style>
