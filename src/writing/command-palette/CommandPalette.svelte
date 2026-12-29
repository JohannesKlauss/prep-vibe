<script lang="ts">
  import { Command, Dialog } from "bits-ui";
  import FilePlus from "@lucide/svelte/icons/file-plus";
  import Printer from "@lucide/svelte/icons/printer";
  import Search from "@lucide/svelte/icons/search";
  import { isComposingKey } from "../writing-shortcuts";
  import type { PaletteView } from "./writing-command-palette.svelte";

  let {
    view,
    onQuery,
    onSubmit,
    onDismiss,
  }: {
    view: PaletteView;
    onQuery: (query: string) => void;
    onSubmit: (view: PaletteView, id: string) => void;
    onDismiss: () => void;
  } = $props();

  let input = $state<HTMLInputElement | null>(null);
  let selected = $state("");
  let composing = false;

  const notice = $derived(
    view.rows.length
      ? view.query.trim() && view.rows.find((row) => row.kind === "needs-input")?.problem.message
      : "No matching commands.",
  );

  $effect.pre(() => {
    selected = view.rows.find((row) => row.kind === "ready")?.id ?? "";
  });

  function onInputKey(event: KeyboardEvent) {
    if (event.key !== "Enter") return;

    event.stopPropagation();

    if (composing || isComposingKey(event)) return;

    event.preventDefault();

    if (!event.repeat && selected) onSubmit(view, selected);
  }
</script>

<Dialog.Root
  open
  onOpenChange={(open) => {
    if (!open) onDismiss();
  }}
>
  <Dialog.Overlay class="command-palette-scrim" />
  <Dialog.Content
    class="command-palette"
    onOpenAutoFocus={(event) => {
      event.preventDefault();
      input?.focus({ preventScroll: true });
    }}
    onCloseAutoFocus={(event) => event.preventDefault()}
    onEscapeKeydown={(event) => {
      if (event.repeat || composing || isComposingKey(event)) event.preventDefault();
    }}
  >
    <Dialog.Title class="command-palette-title">Command Palette</Dialog.Title>
    <Command.Root
      label="Search commands"
      shouldFilter={false}
      vimBindings={false}
      bind:value={selected}
    >
      <div class="query">
        <Search size={16} aria-hidden="true" />
        <Command.Input
          bind:ref={input}
          bind:value={() => view.query, onQuery}
          aria-label="Search commands"
          placeholder="Search commands…"
          onkeydown={onInputKey}
          oncompositionstart={() => (composing = true)}
          oncompositionend={() => (composing = false)}
        />
      </div>
      <div class="results">
        <Command.List aria-label="Commands" hidden={!view.rows.length}>
          <Command.Viewport>
            {#each [view] as presentedView (presentedView)}
              {#each presentedView.rows as row (row.id)}
                <Command.Item
                  class="command-palette-result"
                  value={row.id}
                  disabled={row.kind === "needs-input"}
                  onmousedown={(event) => event.preventDefault()}
                  onSelect={() => {
                    if (!composing) onSubmit(presentedView, row.id);
                  }}
                >
                  {#if row.id === "new-note"}<FilePlus size={16} aria-hidden="true" />{/if}
                  {#if row.id === "export-pdf"}<Printer size={16} aria-hidden="true" />{/if}
                  <span>{row.label}</span>
                  {#if row.kind === "needs-input"}
                    <span class="problem">{row.problem.message}</span>
                  {:else if selected === row.id}
                    <kbd aria-hidden="true">↵</kbd>
                  {/if}
                </Command.Item>
              {/each}
            {/each}
          </Command.Viewport>
        </Command.List>
        <p class:status-only={view.rows.length > 0} role="status">{notice}</p>
      </div>
    </Command.Root>
    <footer>
      <Dialog.Close class="close"><kbd aria-hidden="true">Esc</kbd> Close</Dialog.Close>
    </footer>
  </Dialog.Content>
</Dialog.Root>

<style>
  :global(.command-palette-scrim) {
    background: #00000042;
    inset: 0;
    position: fixed;
    z-index: 26;
  }

  :global(.command-palette) {
    background: var(--elevated);
    border-radius: 8px;
    box-shadow: 0 16px 48px #0006;
    color: var(--ink);
    font: 13px/1.4 var(--chrome-family);
    inset: min(72px, 16dvh) 0 auto;
    margin-inline: auto;
    max-height: calc(100dvh - min(72px, 16dvh) - 16px);
    overflow: auto;
    position: fixed;
    width: min(460px, calc(100vw - 32px));
    z-index: 27;
  }

  :global(.command-palette-title),
  .status-only {
    clip-path: inset(50%);
    position: absolute;
    white-space: nowrap;
  }

  .query {
    align-items: center;
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: 6px;
    color: var(--secondary);
    display: flex;
    gap: 10px;
    margin: 10px 10px 6px;
    min-height: 38px;
    padding-inline: 10px;
  }

  .query:focus-within {
    border-color: var(--accent);
  }

  .query :global(input) {
    background: transparent;
    border: 0;
    caret-color: var(--accent);
    color: var(--ink);
    flex: 1;
    font: inherit;
    min-width: 0;
    outline: none;
    padding-block: 8px;
  }

  .query :global(input::placeholder) {
    color: var(--secondary);
  }

  .results {
    padding: 0 10px 8px;
  }

  .results :global(.command-palette-result) {
    align-items: center;
    border-radius: var(--control-radius);
    cursor: pointer;
    display: flex;
    flex-wrap: wrap;
    font-weight: 600;
    gap: 4px 10px;
    min-height: 36px;
    padding-inline: 11px;
  }

  .results :global([data-selected]) {
    background: var(--selection);
  }

  .results :global([aria-disabled="true"]) {
    cursor: default;
  }

  .results kbd,
  .problem {
    color: var(--secondary);
    margin-inline-start: auto;
  }

  .results p {
    align-content: center;
    color: var(--secondary);
    margin: 0;
    min-height: 36px;
    padding-inline: 11px;
  }

  footer {
    border-block-start: 1px solid var(--divider);
    display: flex;
    justify-content: flex-end;
    padding: 4px 10px;
  }

  footer :global(.close) {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    font: 11px var(--chrome-family);
    padding: 5px 7px;
  }

  footer :global(.close:hover) {
    background: var(--selection);
    color: var(--ink);
  }

  footer kbd {
    color: var(--ink);
    margin-inline-end: 3px;
  }

  kbd {
    font: 600 11px/1 var(--chrome-family);
    white-space: nowrap;
  }
</style>
