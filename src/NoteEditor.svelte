<script lang="ts">
  import { onMount } from "svelte";
  import type { EditStep, Snapshot } from "./campaign-workspace";
  import type { NoteContext } from "./pfm";
  import type { EditorMenuAction } from "./editor-commands";
  import { mountNoteEditor } from "./note-editor";

  type Props = {
    snapshot: Snapshot;
    context: NoteContext;
    title: string | undefined;
    onEdit: (step: EditStep) => void;
    onBlockedEdit: () => void;
    canEdit: () => boolean;
  };

  let { snapshot, context, title, onEdit, onBlockedEdit, canEdit }: Props = $props();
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

  onMount(() => {
    editor = mountNoteEditor(host, snapshot, context, title, { onEdit, onBlockedEdit, canEdit });

    return () => editor?.destroy();
  });
</script>

<div class="note-editor" bind:this={host}></div>

<style>
  .note-editor {
    height: 100%;
  }
</style>
