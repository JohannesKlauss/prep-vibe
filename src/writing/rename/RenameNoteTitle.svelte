<script lang="ts">
  import { tick } from "svelte";
  import { noteTitleFromPath, type NotePath } from "../../workspace/campaign-workspace";
  import type { NoteRename } from "./note-rename.svelte";

  let { path, rename }: { path: NotePath; rename: NoteRename } = $props();

  const errorId = $props.id();
  const title = $derived(noteTitleFromPath(path));

  const draft = $derived(
    rename.draft?.path === path && rename.draft.surface === "inline" ? rename.draft : undefined,
  );

  const error = $derived(draft && rename.error);
  let field = $state<HTMLInputElement>();
  let button: HTMLButtonElement;

  $effect(() => {
    field?.focus();
    field?.select();
  });

  async function handleKey(event: KeyboardEvent) {
    if (event.isComposing) return;

    if (event.key !== "Enter" && event.key !== "Escape") return;

    event.preventDefault();
    event.stopPropagation();

    const finished = event.key === "Escape" ? rename.cancel() : await rename.confirm();

    if (finished) {
      await tick();
      button?.focus({ preventScroll: true });
    } else {
      field?.focus({ preventScroll: true });
    }
  }
</script>

<div class="title-line">
  <h1 class:editing={draft} aria-label={title}>
    <button
      bind:this={button}
      type="button"
      title="Rename note"
      aria-label={`Rename ${title}`}
      aria-keyshortcuts="F6"
      onclick={() => rename.begin(path, "inline")}>{title}</button
    >
  </h1>
  {#if draft}
    <input
      bind:this={field}
      type="text"
      aria-label="Note title"
      data-note-title-input
      aria-invalid={Boolean(error)}
      aria-describedby={error ? errorId : undefined}
      aria-busy={rename.submitting}
      autocomplete="off"
      spellcheck="false"
      placeholder="Note Title"
      readonly={rename.locked}
      value={draft.title}
      oninput={(event) => rename.input(event.currentTarget.value)}
      onkeydown={handleKey}
    />
  {/if}
</div>
{#if error}<p id={errorId} role="alert">{error}</p>{/if}

<style>
  .title-line {
    position: relative;
    white-space: normal;
  }

  h1,
  input {
    font: inherit;
    letter-spacing: inherit;
    margin: 0;
  }

  button,
  input {
    background: transparent;
    border: 0;
    color: var(--ink);
    font: inherit;
    letter-spacing: inherit;
    padding: 0;
  }

  button {
    cursor: text;
    max-width: 100%;
    overflow-wrap: anywhere;
    text-align: start;
    vertical-align: top;
  }

  h1.editing button {
    visibility: hidden;
  }

  h1 > button:focus-visible,
  input[type="text"]:focus-visible {
    background: transparent;
  }

  h1 > button:focus-visible {
    text-decoration: underline 2px var(--focus);
    text-underline-offset: 0.14em;
  }

  input {
    block-size: 1lh;
    caret-color: var(--accent);
    inset: 0 0 auto;
    outline: none;
    position: absolute;
    width: 100%;
  }

  input::placeholder {
    color: color-mix(in srgb, var(--secondary) 76%, var(--canvas));
    opacity: 1;
  }

  p {
    color: var(--danger);
    font: 13px/1.4 var(--chrome-family);
    letter-spacing: normal;
    margin: 5px 0 0;
    white-space: normal;
  }
</style>
