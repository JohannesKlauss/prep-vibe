<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { getContext } from "svelte";
  import { parseImageDestination } from "../../campaign/images/image-destination";
  import { readerContext, type ReaderContext } from "./reader-context";

  let { src, alt = "" }: { src?: string; alt?: string } = $props();

  const context = getContext<ReaderContext>(readerContext);
  const image = $derived(src && parseImageDestination(context.note.path, src));
  let objectUrl = $state<string>();

  $effect(() => {
    const { workspace } = context.note.campaign;
    const store = context.workspace;
    let active = true;
    let url: string | undefined;
    objectUrl = undefined;

    if (image) {
      const file = image.file;
      const extension = file.slice(file.lastIndexOf(".") + 1);
      const type = extension === "jpg" ? "image/jpeg" : `image/${extension}`;

      void store.readNoteImage({ workspace, image }).then((result) => {
        if (active && Result.isSuccess(result)) {
          url = URL.createObjectURL(new Blob([result.value], { type }));
          objectUrl = url;
        }
      });
    }

    return () => {
      active = false;

      if (url) URL.revokeObjectURL(url);
    };
  });
</script>

{#if objectUrl}
  <img src={objectUrl} {alt} onerror={() => (objectUrl = undefined)} />
{:else}
  {alt}
{/if}

<style>
  img {
    display: inline-block;
    height: auto;
    max-width: 100%;
    vertical-align: middle;
  }
</style>
