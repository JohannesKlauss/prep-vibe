<script lang="ts">
  import type { ParsePlugin } from "@mdsvex/parse";
  import Markdown from "mdsvex/Markdown.svelte";
  import { setContext, type Snippet } from "svelte";
  import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
  import PfmLiteral from "./PfmLiteral.svelte";
  import ReaderLink from "./ReaderLink.svelte";
  import ReaderImage from "./ReaderImage.svelte";
  import NpcStatBlock from "./NpcStatBlock.svelte";
  import NoteCallout from "./NoteCallout.svelte";
  import NoteField from "./NoteField.svelte";
  import NoteFields from "./NoteFields.svelte";
  import ReaderListItem from "./ReaderListItem.svelte";
  import NoteTimeline from "./NoteTimeline.svelte";
  import NoteEmbed from "../../authoring/embeds/NoteEmbed.svelte";
  import RandomTable from "../../authoring/random-tables/RandomTableReader.svelte";
  import { projectPfmInContext, type NoteContext, type PfmDocument } from "../../authoring/pfm/pfm";
  import type { EmbedWorkspace } from "../../authoring/embeds/embed-workspace";
  import { searchPassageMarker } from "../../authoring/pfm/pfm-reading-plugin";
  import { readerContext } from "./reader-context";

  type Props = {
    noteParent?: Snippet;
    titleControl?: Snippet;
    workspace: CampaignWorkspace;
    context: NoteContext;
    document: PfmDocument;
    canToggleTasks: boolean;
    toggleTask: (from: number) => void;
    embeds: EmbedWorkspace;
    embedTrail?: readonly string[];
    jumpFrom?: number;
    onJump?: () => void;
  };

  let {
    noteParent,
    titleControl,
    workspace,
    context,
    document,
    canToggleTasks,
    toggleTask,
    embeds,
    embedTrail,
    jumpFrom,
    onJump,
  }: Props = $props();

  setContext(readerContext, {
    get workspace() {
      return workspace;
    },
    get canToggleTasks() {
      return canToggleTasks;
    },
    toggleTask: (from: number) => toggleTask(from),
    get note() {
      return context;
    },
    get embeds() {
      return embeds;
    },
    get embedTrail() {
      return embedTrail;
    },
    randomTableAt(fromUtf16: number) {
      const { projection } = currentDocument;
      const directive = projection.directives.find(({ range }) => range.fromUtf16 === fromUtf16);
      const value = directive?.value;

      if (value?.kind === "random-table" && value.state === "complete") return value.table;
    },
  });

  let reader: HTMLElement;
  const currentDocument = $derived(projectPfmInContext(document, context));
  const reading = $derived(currentDocument.readProjection());
  const content = $derived(reading.content);

  const renderedJump = $derived(jumpFrom);

  $effect(() => {
    if (renderedJump === undefined) return;

    const observer = new MutationObserver(scrollToMarker);

    function scrollToMarker() {
      const marker = reader.querySelector<HTMLElement>("[data-search-passage]");

      if (!marker) return;

      observer.disconnect();
      const target = marker.dataset.searchPassage === "wrapper" ? marker.firstElementChild : marker;
      target?.scrollIntoView({ block: "start" });
      onJump?.();
    }

    observer.observe(reader, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-search-passage"],
    });
    scrollToMarker();

    return () => observer.disconnect();
  });

  const markHeadings: ParsePlugin = {
    name: "prep-vibe-reader-headings",
    heading: {
      parse(node) {
        node.attrs["data-note-heading"] = true;
      },
    },
  };

  const plugins = $derived(
    content.kind === "pfm"
      ? [
          ...(content.plugins ?? []),
          ...(renderedJump !== undefined ? [searchPassageMarker(renderedJump)] : []),
          ...(embedTrail ? [] : [markHeadings]),
        ]
      : [],
  );

  const components = { a: ReaderLink, img: ReaderImage, li: ReaderListItem };

  const directives = Object.assign(Object.create(null), {
    NpcStatBlock,
    PfmLiteral,
    Callout: NoteCallout,
    Timeline: NoteTimeline,
    ReadAloud: NoteCallout,
    StatSheet: NoteCallout,
    InfoBox: NoteCallout,
    NoteEmbed,
    RandomTable,
    PrepVibeFields: NoteFields,
    PrepVibeField: NoteField,
    PrepVibeFieldGroup: NoteField,
  });
</script>

<article
  bind:this={reader}
  class="note-reader"
  class:embedded={embedTrail}
  aria-label={embedTrail ? undefined : "Note preview"}
>
  {#if titleControl}
    <div class="note-document-title">{@render titleControl()}</div>
    {@render noteParent?.()}
  {/if}
  {#if content.kind === "pfm"}
    <Markdown source={content.safeSource} {components} {directives} {plugins} />
  {:else}
    <pre class="literal">{#if renderedJump === undefined}{content.text}{:else}{content.text.slice(
          0,
          renderedJump,
        )}<span data-search-passage="literal">{content.text[renderedJump]}</span
        >{content.text.slice(renderedJump + 1)}{/if}</pre>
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

  .note-document-title {
    font: 500 var(--title-size)/1.17 var(--title-family);
    letter-spacing: -0.032em;
    padding-block-end: 0.55em;
  }

  .embedded {
    padding: 0;
  }

  .embedded > :global(:first-child) {
    margin-block-start: 0;
  }

  .embedded > :global(:last-child) {
    margin-block-end: 0;
  }

  .note-reader :global(.note-block) {
    border-inline-start: 2px solid var(--divider);
    margin-block: 1em;
    padding: 0.5em 0.75em;
  }

  .note-reader :global(.note-block[data-tone="warning"]) {
    border-inline-start-color: var(--accent);
  }

  .note-reader :global([data-search-passage="wrapper"]) {
    display: contents;
  }

  .literal {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
