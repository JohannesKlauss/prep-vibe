<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { onMount } from "svelte";
  import GeneralNoteOptions from "./GeneralNoteOptions.svelte";
  import type { Campaign, NewNoteRequest } from "./campaign-workspace";
  import { describeGeneralNote, proposeGeneralNote } from "./general-note";

  type Props = {
    campaign: Campaign;
    creating: boolean;
    onCreate: (request: NewNoteRequest) => Promise<string>;
    onDismiss: () => void;
  };

  let { campaign, creating, onCreate, onDismiss }: Props = $props();
  const id = $props.id();
  let dialog: HTMLDialogElement;
  let titleInput: HTMLInputElement;
  let title = $state("");
  let writeError = $state("");
  let lastRequest: NewNoteRequest | undefined;
  const directory = $derived(campaign.generalNotesDirectory ?? "Notes");
  const proposal = $derived(proposeGeneralNote(title, campaign.notes, directory));
  const presentation = $derived(describeGeneralNote(title, proposal, directory));
  const validation = $derived(title.trim() && !presentation.canCreate ? presentation.label : "");
  const error = $derived(validation || writeError);

  onMount(() => {
    dialog.showModal();
    titleInput.focus();
  });

  function dismiss() {
    if (!creating) {
      dialog.close();
      onDismiss();
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();

    if (creating || Result.isFailure(proposal)) {
      return;
    }

    const operationId =
      lastRequest?.target === proposal.value.target ? lastRequest.operationId : crypto.randomUUID();

    lastRequest = { ...proposal.value, operationId, workspace: campaign.workspace };
    writeError = "";
    writeError = await onCreate(lastRequest);

    if (writeError) {
      titleInput.focus();
    }
  }
</script>

<dialog
  class="general-note-panel"
  bind:this={dialog}
  aria-labelledby={`${id}-heading`}
  oncancel={(event) => {
    event.preventDefault();
    dismiss();
  }}
  onkeydown={(event) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  }}
>
  <h2 id={`${id}-heading`}>New Note</h2>
  <form onsubmit={submit}>
    <div class="title-field">
      <label for={`${id}-title`}>Title</label>
      <input
        id={`${id}-title`}
        bind:this={titleInput}
        bind:value={title}
        autocomplete="off"
        readonly={creating}
        aria-invalid={Boolean(validation)}
        aria-describedby={error ? `${id}-error` : undefined}
        oninput={() => (writeError = "")}
      />
    </div>
    <GeneralNoteOptions
      mode="dialog"
      {presentation}
      {error}
      {creating}
      messageId={`${id}-error`}
      onDismiss={dismiss}
    />
  </form>
</dialog>

<style>
  dialog {
    inset: 0;
    margin: auto;
    max-height: calc(100dvh - 32px);
    position: fixed;
    width: min(364px, calc(100% - 32px));
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 48%);
  }

  h2 {
    font: 600 16px/1.28 var(--chrome-family);
    margin: 3px 8px 12px;
  }

  .title-field {
    margin: 0 8px 12px;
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
</style>
