<script lang="ts">
  import { mount, onMount, unmount, untrack } from "svelte";
  import type { NoteProperties } from "../../campaign/notes/note-properties";
  import NoteParentByline from "../../campaign/note-parents/NoteParentByline.svelte";
  import type { WritingScreenModel } from "../writing-screen.svelte";
  import type { TypedCreatePlan, EditStep, Snapshot } from "../../workspace/campaign-workspace";
  import { Result } from "@praha/byethrow";
  import { Option } from "byenull";
  import type { BlockTarget, NoteContext } from "../../authoring/pfm/pfm";
  import type { EmbedSource } from "../../authoring/embeds/embed-content";
  import type { EmbedWorkspace } from "../../authoring/embeds/embed-workspace";
  import type { EditorMenuAction } from "./editor-menu";
  import type { ReturnPoint } from "../navigation/go-command";
  import { mountNoteEditor, type CreatedLink, type EditorGoState } from "./note-editor";
  import type { BlockedEditReason } from "./editor-transactions";
  import type { NoteRename } from "../rename/note-rename.svelte";
  import RenameNoteTitle from "../rename/RenameNoteTitle.svelte";

  type Props = {
    noteParent?: WritingScreenModel;
    onPropertiesChange?: (properties: NoteProperties) => void;
    snapshot: Snapshot;
    context: NoteContext;
    rename: NoteRename;
    onEdit: (step: EditStep, status: "pending" | "saved") => void;
    nextActionOrder: () => number;
    onCreate: (plan: TypedCreatePlan) => Promise<CreatedLink | undefined>;
    onBlockedEdit: (reason?: BlockedEditReason) => void;
    parentHistoryBlock: (properties: NoteProperties) => BlockedEditReason | undefined;
    onAnchorMessage: (message: string) => void;
    canEdit: () => boolean;
    canAnchor: () => boolean;
    embeds: EmbedWorkspace;
    onGoState: (state: EditorGoState | undefined) => void;
  };

  let {
    noteParent,
    onPropertiesChange,
    snapshot,
    context,
    rename,
    onEdit,
    nextActionOrder,
    onCreate,
    onBlockedEdit,
    parentHistoryBlock,
    onAnchorMessage,
    canEdit,
    canAnchor,
    embeds,
    onGoState,
  }: Props = $props();

  const id = $props.id();
  let host: HTMLDivElement;
  let editor = $state.raw<ReturnType<typeof mountNoteEditor>>();

  export function headlineObserver() {
    return editor?.watchHeadlines;
  }

  export function findInNote() {
    return editor?.find;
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

  export function focusSourceTarget(target: BlockTarget) {
    return editor?.focusSourceTarget(target) ?? false;
  }

  export function scrollToPassage(from: number) {
    editor?.scrollToPassage(from);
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

  export function nextWritingUndo() {
    return editor?.nextWritingUndo() ?? Option.none();
  }

  export function isolateWritingGroup() {
    editor?.isolateWritingGroup();
  }

  export function changeNoteParent(
    ...args: Parameters<ReturnType<typeof mountNoteEditor>["changeNoteParent"]>
  ) {
    return editor?.changeNoteParent(...args) ?? Result.fail({ kind: "stale-source" } as const);
  }

  export function readDocument() {
    return editor?.readDocument();
  }

  export function readDraftSource() {
    return editor?.readDraftSource();
  }

  export function applyCommittedRewrite(
    rewrite: Parameters<ReturnType<typeof mountNoteEditor>["applyCommittedRewrite"]>[0],
  ) {
    editor?.applyCommittedRewrite(rewrite);
  }

  export function readEmbedSource(context: NoteContext) {
    return editor?.readEmbedSource(context);
  }

  export function anchorEmbedTarget(source: EmbedSource, target: BlockTarget) {
    return editor?.anchorEmbedTarget(source, target) ?? Result.fail("stale-source" as const);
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

  function mountNoteParent(screen: WritingScreenModel, target: HTMLElement) {
    const component = mount(NoteParentByline, {
      target,
      props: {
        screen,
        get child() {
          return snapshot.path;
        },
      },
    });

    return () => void unmount(component);
  }

  function mountTitle(target: HTMLElement) {
    const component = mount(RenameNoteTitle, {
      target,
      props: {
        rename,
        get path() {
          return snapshot.path;
        },
      },
    });

    return () => void unmount(component);
  }

  onMount(() => {
    const screen = noteParent;
    editor = mountNoteEditor(host, id, snapshot, context, context.title, {
      mountNoteTitle: mountTitle,
      mountNoteParent: screen ? (target) => mountNoteParent(screen, target) : undefined,
      onPropertiesChange,
      onEdit,
      nextActionOrder,
      onCreate,
      onBlockedEdit,
      parentHistoryBlock,
      onAnchorMessage,
      canEdit,
      canAnchor,
      embeds,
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
