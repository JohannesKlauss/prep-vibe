<script lang="ts">
  import { onMount } from "svelte";
  import type { EditStep, Snapshot } from "./campaign-workspace";
  import type { NoteContext } from "./pfm";
  import type { EditorMenuAction } from "./editor-menu";
  import type { ActiveQuery } from "./general-note";
  import { mountNoteEditor, type CreatedLink } from "./note-editor";

  type Props = {
    snapshot: Snapshot;
    context: NoteContext;
    title: string | undefined;
    onEdit: (step: EditStep) => void;
    onCreate: (query: ActiveQuery, markdownLf: string) => Promise<CreatedLink | undefined>;
    onBlockedEdit: () => void;
    onCompositionSettled: () => void;
    canEdit: () => boolean;
  };

  let {
    snapshot,
    context,
    title,
    onEdit,
    onCreate,
    onBlockedEdit,
    onCompositionSettled,
    canEdit,
  }: Props = $props();

  const id = $props.id();
  let host: HTMLDivElement;
  let editor: ReturnType<typeof mountNoteEditor> | undefined;

  export function focus() {
    editor?.focus();
  }

  export function runMenuAction(action: EditorMenuAction) {
    editor?.runMenuAction(action);
  }

  export function readDocument() {
    return editor?.readDocument();
  }

  export function isComposing() {
    return editor?.isComposing() ?? false;
  }

  export function isCreating() {
    return editor?.isCreating() ?? false;
  }

  onMount(() => {
    editor = mountNoteEditor(host, id, snapshot, context, title, {
      onEdit,
      onCreate,
      onBlockedEdit,
      onCompositionSettled,
      canEdit,
    });

    return () => editor?.destroy();
  });
</script>

<div class="note-editor" bind:this={host}></div>

<style>
  .note-editor {
    height: 100%;
  }
</style>
