<script lang="ts">
  import { getContext } from "svelte";
  import { parseImageDestination } from "../../campaign/images/image-destination";
  import NoteImage from "../NoteImage.svelte";
  import { readerContext, type ReaderContext } from "./reader-context";

  let { src, alt = "" }: { src?: string; alt?: string } = $props();

  const context = getContext<ReaderContext>(readerContext);
  const image = $derived(src ? parseImageDestination(context.note.path, src) : undefined);
</script>

<NoteImage {image} {alt} workspace={context.note.campaign.workspace} store={context.workspace} />
