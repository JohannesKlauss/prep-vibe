<script lang="ts">
  import { tick } from "svelte";
  import { Result } from "@praha/byethrow";
  import type { TypedNoteEntry, WorkspaceError } from "./campaign-workspace";
  import type { AnchorError } from "./editor-blocks";
  import type { EmbedReference } from "./embed-reference";
  import type { InsertChoice } from "./editor-slash";
  import type { NoteContext } from "./pfm";
  import { relativeNoteDestination } from "./pfm-links";
  import { embedPassages, type EmbedSource } from "./embed-content";
  import { anchorFailureMessage, type EmbedWorkspace } from "./embed-workspace";
  import { slashActions } from "./slash-choices";

  type Option = {
    id: string;
    label: string;
    detail?: string;
    choose: () => void | Promise<void>;
  };

  let {
    listId,
    query,
    host,
    embeds,
    prepareInsertion,
    onClose,
    focusEditor,
    onActiveOption,
  }: {
    listId: string;
    query: string;
    host: NoteContext;
    embeds: EmbedWorkspace;
    prepareInsertion: () => (choice: InsertChoice) => boolean;
    onClose: () => void;
    focusEditor: () => void;
    onActiveOption: (id: string | null) => void;
  } = $props();

  let step = $state<"commands" | "notes" | "contents">("commands");
  let note = $state.raw<TypedNoteEntry>();
  let blockSource = $state.raw<EmbedSource | null>();
  let filter = $state({ text: "", index: 0 });
  let busy = $state(false);
  let message = $state("");
  let input = $state<HTMLInputElement>();
  let list: HTMLDivElement;
  let request = 0;

  const labels = {
    commands: "Insert",
    notes: "Choose a note",
    contents: "Choose what to embed",
  };

  const matching = (value: string, filter: string) =>
    filter
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((part) => value.toLowerCase().includes(part));

  const options = $derived.by((): readonly Option[] => {
    if (step === "commands") {
      return slashActions
        .filter(({ label }) => matching(label, query))
        .map((action) => ({
          ...action,
          choose: () => {
            if (action.id === "embed") {
              go("notes");
            } else if (!prepareInsertion()({ kind: "local", block: action.id })) {
              message = "Choose a place in the note’s prose to insert a block.";
            }
          },
        }));
    }

    if (step === "notes") {
      return host.campaign.notes
        .filter(
          ({ path, title }) => path !== host.path && matching(title + " " + path, filter.text),
        )
        .map((entry) => ({
          id: entry.path,
          label: entry.title,
          detail: entry.path.split("/").slice(0, -1).join("/") || "Campaign",
          choose: () => chooseNote(entry),
        }));
    }

    const passages = (blockSource ? embedPassages(blockSource) : []).map((passage) => ({
      ...passage,
      id: String(passage.target.range.fromUtf16),
      choose: () => insertBlock(passage.target),
    }));

    return [
      {
        id: "summary",
        label: "Summary",
        detail: "Note title, type and a short excerpt",
        choose: insertSummary,
      },
      ...passages,
    ].filter(({ label, detail }) => matching(label + " " + detail, filter.text));
  });

  const active = $derived(Math.min(filter.index, Math.max(0, options.length - 1)));
  const activeId = $derived(options.length && !busy ? `${listId}-${active}` : null);

  const status = $derived.by(() => {
    if (busy) return "Linking passage…";

    if (message) return message;

    if (step === "contents") {
      if (blockSource === undefined) return "Reading note…";

      if (blockSource === null) return "Couldn’t open this note. Go back to try again.";

      if (!filter.text.trim() && options.length === 1) return "This note has no available blocks.";
    }

    return options.length ? "" : "No matches.";
  });

  $effect(() => onActiveOption(step === "commands" ? activeId : null));

  $effect(() => {
    void query;

    if (step === "commands") {
      filter.index = 0;
      message = "";
    }
  });

  $effect(() => () => {
    request += 1;
  });

  function go(next: typeof step) {
    request += 1;
    step = next;
    filter.index = 0;
    filter.text = "";
    busy = false;
    message = "";
    list.scrollTop = 0;

    if (next === "commands") focusEditor();
    else {
      const current = request;
      void tick().then(() => {
        if (request === current) input?.focus({ preventScroll: true });
      });
    }
  }

  function back() {
    if (step === "contents") go("notes");
    else if (step === "notes") go("commands");
    else onClose();
  }

  async function chooseNote(entry: TypedNoteEntry) {
    note = entry;
    blockSource = undefined;
    go("contents");
    const pending = request;

    const source = await embeds.read(entry.path, host);

    if (request === pending) blockSource = Result.isSuccess(source) ? source.value : null;
  }

  function insertReference(insert: ReturnType<typeof prepareInsertion>, reference: EmbedReference) {
    if (!insert({ kind: "embed", reference })) {
      message = "The insertion point changed. Type / to start again.";
    }
  }

  function insertSummary() {
    if (note) {
      insertReference(prepareInsertion(), {
        destination: relativeNoteDestination(host.path, note.path),
        target: { kind: "summary" },
      });
    }
  }

  async function showAnchorFailure(
    error: AnchorError | WorkspaceError,
    source: EmbedSource,
    pending: number,
  ) {
    if (error === "ambiguous-anchor") {
      message = "This anchor is used by more than one passage. Choose another block.";

      return;
    }

    const refreshed = await embeds.read(source.context.path, host);

    if (request !== pending) return;

    blockSource = Result.isSuccess(refreshed) ? refreshed.value : null;
    message = anchorFailureMessage(error);
  }

  async function insertBlock(target: Parameters<EmbedWorkspace["ensureEmbedAnchor"]>[1]) {
    const source = blockSource;

    if (!source) return;

    const insert = prepareInsertion();
    const pending = ++request;
    busy = true;
    message = "";

    try {
      const result = await embeds.ensureEmbedAnchor(source, target);

      if (request !== pending) return;

      if (Result.isSuccess(result)) {
        insertReference(insert, {
          destination: relativeNoteDestination(host.path, source.context.path),
          target: { kind: "block", anchor: result.value },
        });
      } else {
        await showAnchorFailure(result.error, source, pending);
      }
    } finally {
      if (request === pending) busy = false;
    }
  }

  function choose(index: number) {
    if (!busy) void options[index]?.choose();
  }

  function moveSelection(delta: number) {
    if (busy || !options.length) return;

    filter.index = (active + delta + options.length) % options.length;
    const row = list.children[filter.index];

    if (row instanceof HTMLElement) {
      const below = row.offsetTop + row.offsetHeight - list.clientHeight;
      list.scrollTop = Math.min(row.offsetTop, Math.max(list.scrollTop, below));
    }
  }

  export function handleKey(key: string) {
    switch (key) {
      case "Escape":
        back();

        return true;
      case "Enter":
        choose(active);

        return true;
      case "ArrowUp":
        moveSelection(-1);

        return true;
      case "ArrowDown":
        moveSelection(1);

        return true;
      default:
        return false;
    }
  }

  function inputKeys(event: KeyboardEvent) {
    if (!event.isComposing && handleKey(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
</script>

<div class="picker-heading">
  {#if step !== "commands"}
    <button class="back" type="button" aria-label="Back" onclick={back}>‹</button>
  {/if}
  <strong>{labels[step]}</strong>
  {#if step === "contents"}
    <span class="source-title" title={note?.title}>{note?.title}</span>
  {/if}
</div>

{#if step !== "commands"}
  <input
    bind:this={input}
    type="text"
    role="combobox"
    aria-label={labels[step]}
    aria-controls={listId}
    aria-expanded="true"
    aria-autocomplete="list"
    aria-activedescendant={activeId}
    placeholder={step === "notes" ? "Search campaign notes…" : "Filter contents…"}
    bind:value={filter.text}
    oninput={() => {
      filter.index = 0;
      list.scrollTop = 0;
    }}
    onkeydown={inputKeys}
  />
{/if}

<div
  bind:this={list}
  id={listId}
  class="options"
  role="listbox"
  aria-label={labels[step]}
  aria-busy={busy}
>
  {#each options as option, index (option.id)}
    <div
      role="option"
      tabindex="-1"
      id={`${listId}-${index}`}
      title={option.label}
      aria-selected={!busy && index === active}
      class="option"
      class:active={!busy && index === active}
      class:passage-option={step === "contents"}
      aria-disabled={busy}
      onclick={() => choose(index)}
      onkeydown={inputKeys}
      onmousemove={() => {
        if (!busy) filter.index = index;
      }}
    >
      <span>{option.label}</span>
      {#if option.detail}<small>{option.detail}</small>{/if}
    </div>
  {/each}
</div>

{#if status}
  <p class="status" role="status">{status}</p>
{/if}

<div class="keys" aria-hidden="true">
  {#if options.length && !busy}
    <span>↑↓ Select</span>
    <span
      >↵ {(step === "commands" && options[active]?.id !== "embed") || step === "contents"
        ? "Insert"
        : "Choose"}</span
    >
  {/if}
  <span>Esc {step === "commands" ? "Close" : "Back"}</span>
</div>

<style>
  .picker-heading {
    display: grid;
    gap: 1px;
    min-width: 0;
    padding: 1px var(--picker-row-inset) 7px;
    position: relative;
  }

  .source-title {
    color: var(--secondary);
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  .back {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    font: 20px/18px var(--chrome-family);
    inset-block-start: 0;
    inset-inline-start: calc(var(--picker-row-inset) - 14px);
    padding: 0;
    position: absolute;
    width: 14px;
  }

  .back:hover {
    background: var(--selection);
    color: var(--ink);
  }

  .back:focus-visible {
    outline-offset: -1px;
  }

  input {
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    display: block;
    font: inherit;
    margin: 0 0 6px;
    min-width: 0;
    padding: 6px calc(var(--picker-row-inset) - 1px);
    width: 100%;
  }

  input::placeholder {
    color: var(--secondary);
  }

  input:focus {
    border-color: var(--focus);
    outline: none;
  }

  .options {
    max-height: min(298px, 42vh);
    overflow-y: auto;
    position: relative;
    scrollbar-width: thin;
  }

  .option {
    border-radius: 6px;
    cursor: pointer;
    display: grid;
    gap: 1px;
    line-height: 1.3;
    padding: 5px var(--picker-row-inset);
  }

  .option.active {
    background: var(--selection);
    box-shadow: inset 0 0 0 1px var(--focus);
  }

  .option span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .passage-option span {
    display: -webkit-box;
    line-clamp: 2;
    overflow-wrap: anywhere;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }

  small,
  .keys,
  .status {
    color: var(--secondary);
    font-size: 11px;
  }

  .status {
    margin: 0;
    padding: 6px var(--picker-row-inset);
  }

  .keys {
    border-top: 1px solid var(--divider);
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    margin-top: 6px;
    padding: 6px var(--picker-row-inset) 0;
  }
</style>
