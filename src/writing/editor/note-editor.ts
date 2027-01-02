import { defaultKeymap, history, historyKeymap, redo, undo } from "@codemirror/commands";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { Compartment, EditorState, type Transaction } from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view";
import type {
  TypedCreatePlan,
  EditStep,
  NotePath,
  Snapshot,
} from "../../workspace/campaign-workspace";
import { selectEditableText } from "./editor-selection";
import { editorLineEndings, endingState } from "./editor-line-endings";
import { createNoteFind } from "./editor-find.svelte";
import type { MountNoteTitle } from "./editor-note-title";
import { updateCommittedSource } from "./editor-committed-source";
import type { CommittedRewrite } from "../../campaign/deletion/note-deletion-contract";
import {
  deleteEscapedLinkCharacter,
  firstVisiblePosition,
  formattedNote,
  moveBetweenEditableRows,
  movePastLinkForDeletion,
  movePastLinkForEnter,
} from "./editor-projection";
import {
  applyNoteParentChange,
  type MountNoteParent,
} from "../../campaign/note-parents/editor-note-parent";
import type { NoteParentChange } from "../../campaign/note-parents/note-parent";
import {
  notePropertiesFromSnapshot,
  sameNoteProperties,
  type NoteProperties,
} from "../../campaign/notes/note-properties";
import { metadataEnd } from "../../authoring/pfm/note-protection";
import { range, visibleInlineEnd, visibleInlineStart } from "../../authoring/pfm/pfm-tree";
import { noteContext, readPfmDocument } from "./editor-pfm-state";
import {
  dispatchEditorChange,
  planFormatting,
  planPaste,
  type ClipboardInput,
  type FormattingAction,
} from "./editor-commands";
import type { BlockTarget } from "../../authoring/pfm/pfm";
import { type EmbedSource } from "../../authoring/embeds/embed-content";
import { type EmbedWorkspace } from "../../authoring/embeds/embed-workspace";
import { editorNoteEmbeds } from "../../authoring/embeds/editor-note-embeds";
import { editorImageDrop } from "./editor-image-drop";
import { editorNoteImages } from "./editor-note-images";
import { slashPicker } from "../../authoring/blocks/slash-picker.svelte";
import { editorRandomTables } from "../../authoring/random-tables/editor-random-tables.svelte";
import { pointerSelection } from "./editor-pointer-selection";
import { fieldTabTarget } from "./editor-field-navigation";
import { focusSourceTarget } from "./editor-source-focus";
import { planAddField } from "./editor-fields";
import {
  passageAtSelection,
  planBlockAnchor,
  currentSourcePassage,
  type BlockAnchorPlan,
  planTaskToggle,
} from "../../authoring/blocks/editor-blocks";
import { newBlockAnchor } from "../../authoring/blocks/pfm-blocks";
import { formatShortcuts, type EditorMenuAction } from "./editor-menu";
import {
  captureReturnPoint,
  focusRestoredPosition,
  restoreSelectionAndViewport,
  type ReturnPoint,
} from "../navigation/go-command";
import { noteTypePicker } from "../../campaign/creation/note-type-picker.svelte";
import {
  editorTransactions,
  type BlockedEditReason,
  type CreatedLink,
} from "./editor-transactions";
import { convertClipboardHtml } from "../../authoring/pfm/pfm-clipboard";
import type { NoteContext } from "../../authoring/pfm/pfm";
import { observeHeadlines, type WatchHeadlines } from "../headlines/note-headlines";
import {
  isolateWritingGroup,
  nextWritingUndo,
  orderedWritingHistory,
} from "../../campaign/deletion/writing-undo";

export type { CreatedLink } from "./editor-transactions";

export type EditorGoState = { available: boolean; target?: NotePath };

type EditorCallbacks = {
  mountNoteTitle: MountNoteTitle;
  mountNoteParent?: MountNoteParent;
  onPropertiesChange?: (properties: NoteProperties) => void;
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

const editorTheme = EditorView.theme(
  {
    "&": { height: "100%", fontSize: "18px" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--prose-family)",
      lineHeight: "1.57",
      scrollbarWidth: "thin",
      containerType: "inline-size",
    },
    ".cm-content": {
      boxSizing: "border-box",
      marginInline: "auto",
      maxWidth: "calc(var(--note-text-width) + 2 * var(--editor-gutter))",
      padding: "var(--editor-top) var(--editor-gutter) 48px",
      width: "100%",
      caretColor: "var(--accent)",
    },
    ".cm-line": { padding: "0", paddingInlineStart: "var(--note-list-prefix-width, 0px)" },
    ".cm-content > [contenteditable='false']": { display: "flow-root" },
    ".cm-cursor": { borderLeftColor: "var(--accent)" },
    ".cm-selectionLayer, .projected-selection-layer": {
      "--selection-right-inset":
        "max(var(--editor-gutter), (100cqw - var(--note-text-width) - var(--note-margin-extra, 0px)) / 2)",
      "--selection-left-inset":
        "calc(var(--selection-right-inset) + var(--note-margin-extra, 0px))",
      left: "var(--selection-left-inset)",
      right: "var(--selection-right-inset)",
      overflowX: "clip",
      // CodeMirror's marker offsets are relative to the scroller.
      "& > *": { marginLeft: "calc(-1 * var(--selection-left-inset))" },
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
      {
        backgroundColor: "var(--selection)",
      },
    "&.projected-selection-active .cm-cursorLayer, &.projected-selection-active .cm-selectionLayer":
      { visibility: "hidden" },
    ".projected-caret-layer": { visibility: "hidden" },
    "&.cm-focused .projected-caret-layer": { visibility: "visible" },
    ".projected-caret": { borderInlineStart: "1px solid var(--accent)", pointerEvents: "none" },
    ".projected-selection": { backgroundColor: "var(--selection)", pointerEvents: "none" },
    ".cm-placeholder": { color: "var(--secondary)" },
    ".note-heading": {
      fontFamily: "var(--chrome-family)",
      fontWeight: "600",
      lineHeight: "1.35",
    },
    ".note-heading-placeholder": {
      color: "color-mix(in srgb, currentColor 28%, transparent)",
      pointerEvents: "none",
      userSelect: "none",
    },
    ".note-h1, .note-title": {
      font: "500 var(--title-size)/1.17 var(--title-family)",
      letterSpacing: "-0.032em",
      margin: "0",
    },
    ".note-title": { paddingBottom: "0.55em" },
    ".note-bold": { fontWeight: "700" },
    ".note-italic": { fontStyle: "italic" },
    ".note-list-marker": { color: "var(--secondary)" },
    ".note-bullet-line, .note-ordered-list-line, .note-task-line": {
      textIndent: "calc(-1 * var(--note-list-prefix-width))",
    },
    ".note-list-prefix": {
      display: "inline-block",
      inlineSize: "var(--note-list-prefix-width)",
      textIndent: "0",
      whiteSpace: "pre",
    },
    ".note-code": {
      fontFamily: "var(--source-family)",
      backgroundColor: "var(--hover)",
      fontSize: "0.78em",
    },
    ".note-directive": {
      borderInlineStart: "2px solid var(--divider)",
      paddingInlineStart: "calc(12px + var(--note-list-prefix-width, 0px))",
    },
    ".note-directive-callout": { borderInlineStartColor: "var(--accent)" },
    ".note-directive-label": { fontFamily: "var(--chrome-family)", fontWeight: "600" },
    ".note-link": { color: "var(--accent)", textDecoration: "underline" },
  },
  { dark: true },
);

function campaignLinkAtCaret(state: EditorState) {
  const { head } = state.selection.main;
  const document = readPfmDocument(state);
  // Hidden wrappers can share a visual caret boundary with a nested label.
  const start = visibleInlineStart(document.projection, range(head, state.doc.length));
  const position = start === head ? visibleInlineEnd(document.projection, range(0, head)) : start;
  const bindings = Result.pipe(document.readBindings(), Result.unwrap([]));

  const links = bindings.filter(
    (binding) => binding.kind === "link" && binding.target.kind === "campaign-note",
  );

  // The parser visits an outer link before any nested links.
  const link =
    links.findLast(({ range }) => range.fromUtf16 <= position && position < range.toUtf16) ??
    links.findLast(({ range }) => range.toUtf16 === position);

  return link?.kind === "link" && link.target.kind === "campaign-note"
    ? link.target.path
    : undefined;
}

function editorDocument(view: EditorView, contextSlot: Compartment) {
  function readDocument() {
    return readPfmDocument(view.state);
  }

  return {
    readDocument,
    readDraftSource() {
      return {
        markdownLf: view.state.sliceDoc(),
        lineEndings: view.state.field(endingState).endings,
        document: readDocument(),
      };
    },
    readEmbedSource(context: NoteContext): EmbedSource {
      return { context, markdown: view.state.sliceDoc(), document: readDocument() };
    },
    updateContext(context: NoteContext) {
      const current = view.state.facet(noteContext);
      const sameNote = current?.path === context.path && current.title === context.title;

      if (!sameNote || current?.campaign !== context.campaign) {
        view.dispatch({ effects: contextSlot.reconfigure(noteContext.of(context)) });
      }
    },
  };
}

export function mountNoteEditor(
  parent: HTMLElement,
  id: string,
  snapshot: Snapshot,
  context: NoteContext,
  title: string | undefined,
  callbacks: EditorCallbacks,
) {
  const contextSlot = new Compartment();
  let frontmatterEnd = metadataEnd(snapshot.markdownLf);

  function parentHistoryBlock(tr: Transaction) {
    if (!tr.changes.touchesRange(0, Math.max(0, frontmatterEnd - 1))) return;

    const before = notePropertiesFromSnapshot({ markdownLf: tr.startState.sliceDoc() });
    const after = notePropertiesFromSnapshot({ markdownLf: tr.newDoc.toString() });

    return sameNoteProperties(before, after) ? undefined : callbacks.parentHistoryBlock(after);
  }

  const transactions = editorTransactions(context, contextSlot, {
    ...callbacks,
    parentHistoryBlock,
    onInputStateChange: (target) => callbacks.onGoState(goState(target)),
  });

  function runFormatting(action: FormattingAction, target: EditorView) {
    if (!transactions.canFormat(target)) {
      return false;
    }

    const plan = planFormatting(target.state, action);

    if (Result.isFailure(plan)) {
      callbacks.onBlockedEdit();

      return true;
    }

    if (Option.isNone(plan.value)) {
      return false;
    }

    dispatchEditorChange(target, plan.value.value, "input.format");

    return true;
  }

  function makePassageLinkable(target: EditorView) {
    if (!transactions.canFormat(target) || transactions.isCreating()) {
      return true;
    }

    const passage = passageAtSelection(target.state);

    const plan = passage
      ? planBlockAnchor(target.state, passage, newBlockAnchor())
      : Result.fail("no-target");

    if (Result.isFailure(plan)) {
      const message =
        plan.error === "ambiguous-anchor"
          ? "This anchor is used by more than one passage in this note."
          : "Choose a paragraph, heading, or block outside the list or quote.";

      callbacks.onAnchorMessage(message);
    } else {
      if (Option.isSome(plan.value.change)) {
        dispatchEditorChange(target, plan.value.change.value, "input.anchor");
      }

      callbacks.onAnchorMessage("Passage is linkable.");
    }

    return true;
  }

  function addField(target: EditorView, openingFrom?: number) {
    if (!transactions.canFormat(target) || transactions.isCreating()) {
      return false;
    }

    const change = planAddField(target.state, openingFrom);

    if (!change) {
      return false;
    }

    dispatchEditorChange(target, change, "input.format");
    target.focus();

    return true;
  }

  function tabFieldOrIndent(target: EditorView, forward: boolean) {
    if (!transactions.canFormat(target)) {
      return false;
    }

    const destination = fieldTabTarget(target.state, forward);

    if (destination === "leave-editor") {
      return false;
    }

    if (!destination) {
      return runFormatting(forward ? "indent-list" : "outdent-list", target);
    }

    target.dispatch({
      selection: { anchor: destination.fromUtf16, head: destination.toUtf16 },
      scrollIntoView: true,
    });

    return true;
  }

  function toggleTask(from: number) {
    if (!transactions.canFormat(view) || transactions.isCreating()) {
      return false;
    }

    const change = planTaskToggle(view.state, from);

    if (!change) {
      return false;
    }

    dispatchEditorChange(view, change, "input.task");

    return true;
  }

  function runPaste(input: ClipboardInput, target: EditorView) {
    if (!transactions.canFormat(target)) {
      return;
    }

    const plan = planPaste(target.state, input);

    if (Result.isFailure(plan)) {
      callbacks.onBlockedEdit();
    } else if (Option.isSome(plan.value)) {
      dispatchEditorChange(target, plan.value.value, "input.paste");
    }
  }

  function paste(event: ClipboardEvent, target: EditorView) {
    if (transactions.canFormat(target)) {
      const html = event.clipboardData?.getData("text/html");

      runPaste(
        {
          kind: "clipboard",
          plain: event.clipboardData?.getData("text/plain"),
          rich: html ? convertClipboardHtml(target.dom.ownerDocument, html) : undefined,
        },
        target,
      );
    }

    return true;
  }

  const slash = slashPicker(
    id,
    callbacks.embeds,
    (target) => transactions.canFormat(target) && !transactions.isCreating(),
  );

  const picker = noteTypePicker(
    id,
    (query, type) => transactions.startCreation(view, query, type),
    (query, note) => transactions.linkExisting(view, query, note),
  );

  function goState(target: EditorView): EditorGoState | undefined {
    if (target.root.activeElement !== target.contentDOM) {
      return undefined;
    }

    const pickerOpen = picker.isActive(target.state) || slash.active(target.state);

    if (pickerOpen || !transactions.acceptsNavigation(target)) {
      return { available: false };
    }

    const path = campaignLinkAtCaret(target.state);

    return {
      available: true,
      target: path === target.state.facet(noteContext)?.path ? undefined : path,
    };
  }

  const find = createNoteFind();

  const state = EditorState.create({
    doc: snapshot.markdownLf,
    extensions: [
      editorLineEndings(snapshot.lineEndings),
      find.extension,
      history(),
      orderedWritingHistory(callbacks.nextActionOrder),
      keymap.of([
        { key: "Enter", run: movePastLinkForEnter },
        { key: "Delete", run: (view) => deleteEscapedLinkCharacter(view, true) },
        { key: "Backspace", run: (view) => deleteEscapedLinkCharacter(view, false) },
        { key: "Delete", run: (view) => movePastLinkForDeletion(view, true) },
        { key: "Backspace", run: (view) => movePastLinkForDeletion(view, false) },
        { key: "Enter", run: addField },
        { key: "Enter", run: (view) => runFormatting("continue-list", view) },
        {
          key: "Tab",
          run: (view) => tabFieldOrIndent(view, true),
          shift: (view) => tabFieldOrIndent(view, false),
        },
        ...formatShortcuts.map(({ shortcut, action }) => ({
          key: shortcut,
          run: (view: EditorView) => runFormatting(action, view),
          preventDefault: shortcut.startsWith("Mod-"),
        })),
        { key: "Mod-Alt-l", run: makePassageLinkable, preventDefault: true },
        { key: "ArrowUp", run: (view) => moveBetweenEditableRows(view, false) },
        { key: "ArrowDown", run: (view) => moveBetweenEditableRows(view, true) },
        { key: "Mod-a", run: selectEditableText },
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      contextSlot.of(noteContext.of(context)),
      formattedNote(title, {
        toggleTask,
        addField,
        mountNoteTitle: callbacks.mountNoteTitle,
        mountNoteParent: callbacks.mountNoteParent,
      }),
      pointerSelection,
      picker.extensions,
      slash.extensions,
      editorNoteEmbeds(callbacks.embeds),
      editorNoteImages(callbacks.embeds.workspace),
      editorImageDrop({
        store: callbacks.embeds.workspace,
        canDrop: (target) => transactions.canFormat(target) && !transactions.isCreating(),
        report: callbacks.onAnchorMessage,
      }),
      editorRandomTables((target) => transactions.canFormat(target) && !transactions.isCreating()),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && update.changes.touchesRange(0, Math.max(0, frontmatterEnd - 1))) {
          const markdownLf = update.state.sliceDoc();
          frontmatterEnd = metadataEnd(markdownLf);
          callbacks.onPropertiesChange?.(notePropertiesFromSnapshot({ markdownLf }));
        }

        if (update.transactions.length || update.focusChanged) {
          callbacks.onGoState(goState(update.view));
        }
      }),
      drawSelection(),
      EditorView.lineWrapping,
      placeholder("Start writing…"),
      editorTheme,
      EditorView.contentAttributes.of({ "aria-label": "Campaign note" }),
      EditorView.domEventHandlers({ paste }),
    ],
  });

  const view = new EditorView({
    state: state.update({ selection: { anchor: firstVisiblePosition(state) } }).state,
    parent,
    dispatchTransactions: transactions.dispatch,
  });

  const stopTransactions = transactions.watchComposition(view);

  const watchHeadlines: WatchHeadlines = (publish) => observeHeadlines({ editor: view }, publish);

  function commitAnchor({ anchor, change }: BlockAnchorPlan) {
    if (Option.isSome(change)) {
      const expected = change.value.changes.apply(view.state.doc);
      dispatchEditorChange(view, change.value, "input.embed-anchor");

      if (!view.state.doc.eq(expected)) {
        return Result.fail("stale-source" as const);
      }
    }

    return Result.succeed(anchor);
  }

  function anchorEmbedTarget(source: EmbedSource, target: BlockTarget) {
    if (!callbacks.canAnchor()) {
      return Result.fail("stale-source" as const);
    }

    return Result.pipe(
      currentSourcePassage(view.state, source, target),
      Result.andThen((current) => planBlockAnchor(view.state, current, newBlockAnchor())),
      Result.andThen(commitAnchor),
    );
  }

  function changeNoteParent(campaign: NoteContext["campaign"], change: NoteParentChange) {
    if (!callbacks.canAnchor()) {
      return Result.fail({ kind: "stale-source" } as const);
    }

    return applyNoteParentChange(view, campaign, change);
  }

  return {
    find: find.connect(view),
    changeNoteParent,
    applyCommittedRewrite(rewrite: CommittedRewrite) {
      const step = updateCommittedSource(view, rewrite);

      if (step) callbacks.onEdit(step, "saved");
    },
    ...editorDocument(view, contextSlot),
    anchorEmbedTarget,
    watchHeadlines,
    goState: () => goState(view),
    captureReturnPoint: () =>
      captureReturnPoint(view, view.state.facet(noteContext)?.path ?? context.path),
    restoreReturnPoint: (point: ReturnPoint) => restoreSelectionAndViewport(view, point),
    focusReturnPoint: (point: ReturnPoint) => focusRestoredPosition(view, point),
    focusSourceTarget: (target: BlockTarget) =>
      callbacks.canEdit() &&
      !transactions.isComposing() &&
      !transactions.isCreating() &&
      focusSourceTarget(view, target),
    scrollToPassage(from: number) {
      view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
    },
    insertTypedText(text: string) {
      const before = view.state.doc;

      view.dispatch({
        ...view.state.replaceSelection(text),
        scrollIntoView: true,
        userEvent: "input.type",
      });

      return view.state.doc !== before;
    },
    hasFocus: () => view.hasFocus,
    focus(at?: "end") {
      if (at === "end") {
        view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
      }

      view.focus();
      callbacks.onGoState(goState(view));
    },
    runMenuAction(action: EditorMenuAction) {
      if (view.root.activeElement !== view.contentDOM) {
        return;
      }

      if (action.kind === "format") {
        runFormatting(action.action, view);
      } else if (action.kind === "make-passage-linkable") {
        makePassageLinkable(view);
      } else {
        runPaste({ kind: "plain", text: action.text }, view);
      }
    },
    toggleTask,
    runHistory: (redoing: boolean) => (redoing ? redo : undo)(view),
    nextWritingUndo: () => nextWritingUndo(view.state),
    isolateWritingGroup: () => isolateWritingGroup(view),
    isComposing: transactions.isComposing,
    isCreating: transactions.isCreating,
    destroy: () => {
      find.destroy();
      stopTransactions();
      view.destroy();
    },
  };
}
