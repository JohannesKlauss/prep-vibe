<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Dialog } from "bits-ui";
  import { tick } from "svelte";
  import "../../ui/note-dialog.css";
  import NoteTypeOptions from "./NoteTypeOptions.svelte";
  import type { Campaign, NewNoteRequest } from "../../workspace/campaign-workspace";
  import { parseNoteTitle } from "./note-creation";
  import { noteType, type NoteType } from "../notes/note-properties";
  import {
    invalidTitlePrompt,
    noteTypeOptionId,
    noteTypeOptions,
    stepNoteType,
  } from "./typed-note";

  type Props = {
    campaign: Campaign;
    creating: boolean;
    onCreate: (request: NewNoteRequest) => Promise<string>;
    onDismiss: () => void;
  };

  const directions = new Map<string, -1 | 1>([
    ["ArrowUp", -1],
    ["ArrowDown", 1],
  ]);

  const modifiers = ["Shift", "Alt", "Meta", "Control"];

  let { campaign, creating, onCreate, onDismiss }: Props = $props();
  const id = $props.id();
  const listId = `${id}-types`;
  let titleInput: HTMLInputElement;
  let title = $state("");
  let selected = $state<NoteType>("general");
  let writeError = $state("");
  let lastRequest: NewNoteRequest | undefined;
  const parsedTitle = $derived(parseNoteTitle(title));

  const options = $derived(
    noteTypeOptions(campaign, Result.isSuccess(parsedTitle) ? parsedTitle.value : undefined),
  );

  const option = $derived(options[noteType.options.indexOf(selected)]);
  const invalidTitle = $derived(Boolean(title.trim()) && Result.isFailure(parsedTitle));

  const error = $derived(
    (invalidTitle && invalidTitlePrompt(title)) ||
      (option.collision && `${option.collision}. Edit the title or choose another type.`) ||
      writeError,
  );

  function select(type: NoteType) {
    if (!creating && selected !== type) {
      selected = type;
      writeError = "";
    }
  }

  function onTitleKeydown(event: KeyboardEvent) {
    if (creating || event.isComposing) return;

    if (modifiers.some((key) => event.getModifierState(key))) return;

    if (event.key === "Enter") {
      event.preventDefault();
      titleInput.form?.requestSubmit();

      return;
    }

    const direction = directions.get(event.key);

    if (!direction) return;

    event.preventDefault();
    select(stepNoteType(selected, direction));
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const plan = option.plan;

    if (creating || !plan) {
      return;
    }

    const operationId =
      lastRequest?.target === plan.target ? lastRequest.operationId : crypto.randomUUID();

    lastRequest = { ...plan, operationId, workspace: campaign.workspace };
    writeError = "";
    writeError = await onCreate(lastRequest);

    if (writeError) {
      titleInput.focus();
    }
  }
</script>

<Dialog.Root
  open
  onOpenChange={async (open) => {
    if (open) return;

    await tick();
    onDismiss();
  }}
>
  <Dialog.Overlay class="note-mutation-overlay new-note-overlay" />
  <Dialog.Content
    class="note-mutation-dialog general-note-panel new-note-dialog"
    interactOutsideBehavior="ignore"
    onEscapeKeydown={(event) => {
      if (creating || event.isComposing) event.preventDefault();
    }}
    onOpenAutoFocus={(event) => {
      event.preventDefault();
      titleInput.focus({ preventScroll: true });
    }}
    onCloseAutoFocus={(event) => event.preventDefault()}
  >
    <Dialog.Title class="new-note-heading">New Note</Dialog.Title>
    <form onsubmit={submit}>
      <div class="title-field">
        <label for={`${id}-title`}>Title</label>
        <input
          id={`${id}-title`}
          bind:this={titleInput}
          bind:value={title}
          autocomplete="off"
          readonly={creating}
          aria-invalid={invalidTitle}
          aria-describedby={error ? `${id}-error` : undefined}
          aria-controls={listId}
          aria-activedescendant={noteTypeOptionId(listId, selected)}
          oninput={() => (writeError = "")}
          onkeydown={onTitleKeydown}
        />
      </div>
      <NoteTypeOptions
        {listId}
        {options}
        {selected}
        disabled={creating}
        onChoose={(type) => {
          select(type);
          titleInput.focus();
        }}
      />
      {#if error}
        <p class="error" id={`${id}-error`} role="alert">{error}</p>
      {/if}
      <div class="actions">
        <span class="hint" aria-hidden="true"><kbd>↑↓</kbd> Select type</span>
        <Dialog.Close class="cancel" type="button" disabled={creating}>
          <kbd aria-hidden="true">Esc</kbd> Cancel
        </Dialog.Close>
        {#if option.plan}
          <button class="create" type="submit" disabled={creating} aria-keyshortcuts="Enter">
            {#if creating}Creating…{:else}<kbd aria-hidden="true">↵</kbd> Create{/if}
          </button>
        {/if}
      </div>
    </form>
  </Dialog.Content>
</Dialog.Root>

<style>
  :global(.new-note-dialog.general-note-panel) {
    display: flex;
    flex-direction: column;
    padding: 12px 4px;
    width: min(364px, calc(100% - 32px));
  }

  :global(.note-mutation-overlay.new-note-overlay) {
    background: transparent;
  }

  :global(.new-note-heading) {
    font: 600 16px/1.28 var(--chrome-family);
    margin: 3px 8px 12px;
  }

  .title-field {
    flex: none;
    margin: 0 8px 12px;
  }

  form {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  label {
    display: block;
    margin-bottom: 5px;
  }

  input {
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    caret-color: var(--accent);
    color: var(--ink);
    font: inherit;
    padding: 7px 9px;
    width: 100%;
  }

  .error {
    color: var(--danger);
    margin: 8px 8px 0;
    overflow-wrap: anywhere;
  }

  .actions {
    align-items: center;
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 6px 12px;
    padding: 8px 8px 0;
  }

  .hint,
  :global(.new-note-dialog .cancel) {
    color: var(--secondary);
    font-size: 11px;
  }

  kbd {
    color: var(--ink);
    font: inherit;
    font-weight: 600;
    margin-inline-end: 2px;
  }

  button,
  :global(.new-note-dialog .cancel) {
    border-radius: var(--control-radius);
    cursor: pointer;
  }

  :global(.new-note-dialog .cancel) {
    background: none;
    border: 0;
    margin-inline-start: auto;
    padding: 4px 0;
  }

  :global(.new-note-dialog .cancel:hover:not(:disabled)) {
    color: var(--ink);
  }

  .create {
    background: var(--selection);
    border: 1px solid var(--focus);
    color: var(--ink);
    font: inherit;
    padding: 4px 10px;
  }

  button:disabled,
  :global(.new-note-dialog .cancel:disabled) {
    cursor: default;
    opacity: 0.65;
  }
</style>
