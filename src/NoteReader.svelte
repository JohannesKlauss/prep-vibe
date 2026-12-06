<script lang="ts">
  import type { ParsePlugin } from "@mdsvex/parse";
  import Markdown from "mdsvex/Markdown.svelte";
  import { setContext, type Snippet } from "svelte";
  import ReaderRoomTitle from "./ReaderRoomTitle.svelte";
  import type { CampaignWorkspace } from "./campaign-workspace";
  import ReaderLink from "./ReaderLink.svelte";
  import ReaderImage from "./ReaderImage.svelte";
  import NpcStatBlock from "./NpcStatBlock.svelte";
  import NoteCallout from "./NoteCallout.svelte";
  import NoteField from "./NoteField.svelte";
  import NoteFields from "./NoteFields.svelte";
  import ReaderListItem from "./ReaderListItem.svelte";
  import NoteTimeline from "./NoteTimeline.svelte";
  import NoteEmbed from "./NoteEmbed.svelte";
  import type { NoteContext, PfmDocument } from "./pfm";
  import type { EmbedWorkspace } from "./embed-workspace";
  import { readerContext } from "./reader-context";

  type Props = {
    roomParent?: Snippet;
    workspace: CampaignWorkspace;
    context: NoteContext;
    document: PfmDocument;
    typed: boolean;
    canToggleTasks: boolean;
    toggleTask: (from: number) => void;
    embeds: EmbedWorkspace;
    embedTrail?: readonly string[];
  };

  let {
    roomParent,
    workspace,
    context,
    document,
    typed,
    canToggleTasks,
    toggleTask,
    embeds,
    embedTrail,
  }: Props = $props();

  setContext(readerContext, {
    get roomParent() {
      return roomParent;
    },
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
  });

  const content = $derived(document.read());
  const hasTitle = $derived(content.kind === "pfm" && document.titleHeading !== undefined);

  function markHeadings(titleOffset?: number): ParsePlugin {
    return {
      heading: {
        parse(node) {
          node.attrs["data-note-heading"] = true;

          if (titleOffset !== undefined && node.position?.start.offset === titleOffset) {
            const title = node.wrap_from("directive_container", { name: "ReaderRoomTitle" });

            return () => title.close();
          }
        },
      },
    };
  }

  const plugins = $derived(
    content.kind === "pfm"
      ? [
          ...(content.plugins ?? []),
          ...(embedTrail
            ? []
            : [markHeadings(roomParent && hasTitle ? content.safeSource.search(/\S/) : undefined)]),
        ]
      : [],
  );

  const components = { a: ReaderLink, img: ReaderImage, li: ReaderListItem };

  const directives = Object.assign(Object.create(null), {
    NpcStatBlock,
    Callout: NoteCallout,
    Timeline: NoteTimeline,
    ReadAloud: NoteCallout,
    StatSheet: NoteCallout,
    InfoBox: NoteCallout,
    NoteEmbed,
    ReaderRoomTitle,
    PrepVibeFields: NoteFields,
    PrepVibeField: NoteField,
    PrepVibeFieldGroup: NoteField,
  });
</script>

<article
  class="note-reader"
  class:embedded={embedTrail}
  aria-label={embedTrail ? undefined : "Note preview"}
>
  {#if typed && !hasTitle && context.title}
    <h1 class="note-document-title">{context.title}</h1>
    {@render roomParent?.()}
  {/if}
  {#if content.kind === "pfm"}
    <Markdown source={content.safeSource} {components} {directives} {plugins} />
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

  .literal {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
