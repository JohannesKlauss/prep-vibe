<script lang="ts">
  import Markdown from "mdsvex/Markdown.svelte";
  import { setContext } from "svelte";
  import type { CampaignWorkspace } from "./campaign-workspace";
  import ReaderLink from "./ReaderLink.svelte";
  import ReaderImage from "./ReaderImage.svelte";
  import NpcStatBlock from "./NpcStatBlock.svelte";
  import NoteCallout from "./NoteCallout.svelte";
  import NoteTimeline from "./NoteTimeline.svelte";
  import { prepareReading, type NoteContext, type PfmProjection } from "./pfm";
  import { readerContext } from "./reader-context";

  type Props = {
    workspace: CampaignWorkspace;
    context: NoteContext;
    document: { markdownLf: string; projection: PfmProjection };
  };

  let { workspace, context, document }: Props = $props();

  setContext(readerContext, {
    get workspace() {
      return workspace;
    },
    get note() {
      return context;
    },
  });

  const content = $derived(prepareReading(document.markdownLf, document.projection, context));
  const components = { a: ReaderLink, img: ReaderImage };

  const directives = Object.assign(Object.create(null), {
    NpcStatBlock,
    Callout: NoteCallout,
    Timeline: NoteTimeline,
  });
</script>

<article class="note-reader" aria-label="Note preview">
  {#if content.kind === "pfm"}
    <Markdown source={content.safeSource} {components} {directives} />
  {:else}
    <pre class="literal">{content.text}</pre>
  {/if}
</article>

<style>
  .note-reader {
    box-sizing: border-box;
    margin-inline: auto;
    max-width: calc(620px + 2 * var(--editor-gutter));
    padding: var(--editor-top) var(--editor-gutter) 48px;
    font: 18px/1.57 var(--prose-family);
  }

  .note-reader :global(h1) {
    font: 500 var(--title-size)/1.17 var(--title-family);
    letter-spacing: -0.032em;
  }

  .note-reader :global(.note-block) {
    border-inline-start: 2px solid var(--divider);
    margin-block: 1em;
    padding: 0.5em 0.75em;
  }

  .note-reader :global(.note-block[data-tone="warning"]) {
    border-inline-start-color: var(--accent);
  }

  .literal {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
