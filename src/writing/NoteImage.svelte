<script lang="ts">
  import type {
    NoteImageRef,
    NoteImageStore,
    WorkspaceHandle,
  } from "../workspace/campaign-workspace";
  import { noteImageSource } from "./note-image-source";

  let {
    image,
    alt,
    workspace,
    store,
    editSource,
  }: {
    image?: NoteImageRef;
    alt: string;
    workspace: WorkspaceHandle;
    store: NoteImageStore;
    editSource?: () => void;
  } = $props();

  const source = $derived(image ? noteImageSource(store, workspace, image) : undefined);
  let failedUrl = $state<string>();
</script>

{#snippet preview()}
  {#if $source && $source !== failedUrl}
    {@const url = $source}
    <img src={url} {alt} onerror={() => (failedUrl = url)} />
  {:else}
    {alt}
  {/if}
{/snippet}

{#if editSource}
  <button
    type="button"
    aria-label={alt ? `Edit image Markdown: ${alt}` : "Edit image Markdown"}
    onclick={editSource}
  >
    {@render preview()}
  </button>
{:else}
  {@render preview()}
{/if}

<style>
  img,
  button {
    display: block;
    margin-inline: auto;
    max-width: 100%;
  }

  img {
    height: auto;
  }

  button {
    border: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
  }

  button:focus-visible {
    outline: 1px solid var(--focus);
  }
</style>
