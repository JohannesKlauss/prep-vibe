<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { TypedCreatePlan, EditStep, Snapshot } from "./campaign-workspace";
  import type { NoteContext } from "./pfm";
  import type { EditorMenuAction } from "./editor-menu";
  import type { ReturnPoint } from "./go-command";
  import { mountNoteEditor, type CreatedLink, type EditorGoState } from "./note-editor";

  type Props = {
    snapshot: Snapshot;
    context: NoteContext;
    title: string | undefined;
    onEdit: (step: EditStep, status: "pending" | "saved") => void;
    onCreate: (plan: TypedCreatePlan) => Promise<CreatedLink | undefined>;
    onBlockedEdit: () => void;
    onAnchorMessage: (message: string) => void;
    onCompositionSettled: () => void;
    canEdit: () => boolean;
    onGoState: (state: EditorGoState | undefined) => void;
  };

  let {
    snapshot,
    context,
    title,
    onEdit,
    onCreate,
    onBlockedEdit,
    onAnchorMessage,
    onCompositionSettled,
    canEdit,
    onGoState,
  }: Props = $props();

  const id = $props.id();
  let host: HTMLDivElement;
  let editor = $state.raw<ReturnType<typeof mountNoteEditor>>();

  export function headlineObserver() {
    return editor?.watchHeadlines;
  }

  export function goState() {
    return editor?.goState();
  }

  export function captureReturnPoint() {
    return editor?.captureReturnPoint();
  }

  export function restoreReturnPoint(point: ReturnPoint) {
    return editor?.restoreReturnPoint(point);
  }

  export function focusReturnPoint(point: ReturnPoint) {
    return editor?.focusReturnPoint(point) ?? false;
  }

  export function insertTypedText(text: string) {
    return editor?.insertTypedText(text) ?? false;
  }

  export function hasFocus() {
    return editor?.hasFocus() ?? false;
  }

  export function focus(at?: "end") {
    editor?.focus(at);
  }

  export function runMenuAction(action: EditorMenuAction) {
    editor?.runMenuAction(action);
  }

  export function toggleTask(from: number) {
    return editor?.toggleTask(from) ?? false;
  }

  export function runHistory(redoing: boolean) {
    return editor?.runHistory(redoing) ?? false;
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

  $effect(() => {
    const currentEditor = editor;
    const currentContext = context;
    untrack(() => currentEditor?.updateContext(currentContext));
  });

  onMount(() => {
    editor = mountNoteEditor(host, id, snapshot, context, title, {
      onEdit,
      onCreate,
      onBlockedEdit,
      onAnchorMessage,
      onCompositionSettled,
      canEdit,
      onGoState,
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
