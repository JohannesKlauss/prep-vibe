<script lang="ts">
  import { Result } from "@praha/byethrow";
  import type {
    NoteImageRef,
    NoteImageStore,
    WorkspaceHandle,
  } from "../workspace/campaign-workspace";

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

  let objectUrl = $state<string>();

  $effect(() => {
    objectUrl = undefined;

    if (!image) return;

    let active = true;
    let url: string | undefined;
    const extension = image.file.slice(image.file.lastIndexOf(".") + 1);
    const type = extension === "jpg" ? "image/jpeg" : `image/${extension}`;

    void store.readNoteImage({ workspace, image }).then((result) => {
      if (active && Result.isSuccess(result)) {
        url = URL.createObjectURL(new Blob([result.value], { type }));
        objectUrl = url;
      }
    });

    return () => {
      active = false;

      if (url) URL.revokeObjectURL(url);
    };
  });
</script>

{#snippet preview()}
  {#if objectUrl}
    <img src={objectUrl} {alt} onerror={() => (objectUrl = undefined)} />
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
