import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import {
  ChangeSet,
  Compartment,
  EditorState,
  Transaction,
  type ChangeSpec,
} from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view";
import type { CreatePlan, EditStep, NotePath, Snapshot } from "./campaign-workspace";
import { editorLineEndings, endingState, suppliedEndings } from "./editor-line-endings";
import {
  blockedEdit,
  firstVisiblePosition,
  formattedNote,
  noteContext,
  projectEditorChanges,
  readPfmProjection,
  touchesHiddenText,
} from "./editor-projection";
import {
  dispatchEditorChange,
  planFormatting,
  planPaste,
  type ClipboardInput,
  type FormattingAction,
} from "./editor-commands";
import { formatShortcuts, type EditorMenuAction } from "./editor-menu";
import {
  captureReturnPoint,
  focusRestoredPosition,
  restoreSelectionAndViewport,
  type ReturnPoint,
} from "./go-command";
import { planGeneralNote, type ActiveQuery } from "./general-note";
import {
  clearPicker,
  generalNotePicker,
  pickerMessage,
  suspendPicker,
} from "./general-note-picker";
import { convertClipboardHtml } from "./pfm-clipboard";
import type { NoteContext } from "./pfm";

type Composition = {
  start: EditorState;
  changes: ChangeSet;
  committed: boolean;
};

export type CreatedLink = { plan: CreatePlan; context: NoteContext };

type Creation = {
  start: EditorState;
  later: Transaction[];
  result?: { link: CreatedLink | undefined };
};

export type EditorGoState = { available: boolean; target?: NotePath };

type EditorCallbacks = {
  onEdit: (step: EditStep, status: "pending" | "saved") => void;
  onCreate: (plan: CreatePlan) => Promise<CreatedLink | undefined>;
  onBlockedEdit: () => void;
  onCompositionSettled: () => void;
  canEdit: () => boolean;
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
    },
    ".cm-content": {
      boxSizing: "border-box",
      marginInline: "auto",
      maxWidth: "calc(620px + 2 * var(--editor-gutter))",
      padding: "var(--editor-top) var(--editor-gutter) 48px",
      width: "100%",
      caretColor: "var(--accent)",
    },
    ".cm-line": { padding: "0" },
    ".cm-cursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
      {
        backgroundColor: "var(--selection)",
      },
    "&.projected-selection-active .cm-cursorLayer, &.projected-selection-active .cm-selectionLayer":
      { visibility: "hidden" },
    ".projected-caret-layer": { visibility: "hidden" },
    "&.cm-focused .projected-caret-layer": { visibility: "visible" },
    ".projected-caret": { borderInlineStart: "1px solid var(--accent)" },
    ".projected-selection": { backgroundColor: "var(--selection)" },
    ".cm-placeholder": { color: "var(--secondary)" },
    ".note-heading": {
      fontFamily: "var(--chrome-family)",
      fontWeight: "600",
      lineHeight: "1.35",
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
    ".note-code": {
      fontFamily: "var(--source-family)",
      backgroundColor: "var(--hover)",
      fontSize: "0.78em",
    },
    ".note-directive": {
      borderInlineStart: "2px solid var(--divider)",
      paddingInlineStart: "12px",
    },
    ".note-directive-callout": { borderInlineStartColor: "var(--accent)" },
    ".note-directive-label": { fontFamily: "var(--chrome-family)", fontWeight: "600" },
    ".note-link": { color: "var(--accent)", textDecoration: "underline" },
  },
  { dark: true },
);

function committedComposition(staged: Composition) {
  const changes: ChangeSpec[] = [];

  if (!staged.committed) {
    return changes;
  }

  staged.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    if (staged.start.sliceDoc(from, to) !== insert.toString()) {
      changes.push({ from, to, insert });
    }
  });

  return changes;
}

export function mountNoteEditor(
  parent: HTMLElement,
  id: string,
  snapshot: Snapshot,
  context: NoteContext,
  title: string | undefined,
  callbacks: EditorCallbacks,
) {
  let composition: Composition | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let creation: Creation | undefined;
  const contextSlot = new Compartment();

  function recordEdit(tr: Transaction) {
    if (tr.docChanged) {
      const step = tr.state.field(endingState).step;

      if (step) {
        callbacks.onEdit(step, "pending");
      }
    }
  }

  function finishCreation() {
    if (!creation?.result || composition) {
      return;
    }

    const { start, later, result } = creation;
    creation = undefined;

    if (!result.link) {
      view.dispatch({
        effects:
          view.root.activeElement === view.contentDOM
            ? suspendPicker.of(false)
            : clearPicker.of(null),
      });
      later.forEach(recordEdit);

      return;
    }

    const { linkEdit } = result.link.plan;
    const { fromUtf16: from, toUtf16: to, insertLf: insert } = linkEdit;
    let patch = start.changes({ from, to, insert });

    let next = start.update({
      changes: patch,
      selection: { anchor: from + insert.length },
      effects: [clearPicker.of(null), contextSlot.reconfigure(noteContext.of(result.link.context))],
      annotations: isolateHistory.of("full"),
      userEvent: "input.link",
      filter: false,
    }).state;

    const rebased: Transaction[] = [];
    let firstLaterEdit = true;

    // CodeMirror maps both sides of each change so later input lands after the link.
    for (const tr of later) {
      const changes = tr.changes.map(patch);
      patch = patch.map(tr.changes, true);

      const endings = tr.docChanged
        ? tr.state.field(endingState).step?.changes.flatMap((change) => change.lineEndings)
        : undefined;

      const isolation =
        tr.annotation(isolateHistory) ?? (firstLaterEdit && !changes.empty ? "before" : undefined);

      const updated = next.update({
        changes,
        selection: tr.newSelection.map(patch, 1),
        annotations: [
          ...(endings ? [suppliedEndings.of(endings)] : []),
          ...(isolation ? [isolateHistory.of(isolation)] : []),
        ],
        userEvent: tr.annotation(Transaction.userEvent),
        filter: false,
      });

      rebased.push(updated);
      next = updated.state;
      firstLaterEdit &&= changes.empty;
    }

    const { scrollLeft, scrollTop } = view.scrollDOM;
    view.setState(next);
    view.scrollDOM.scrollLeft = scrollLeft;
    view.scrollDOM.scrollTop = scrollTop;
    view.dispatch({ effects: EditorView.scrollIntoView(next.selection.main) });
    callbacks.onEdit({ changes: [linkEdit] }, "saved");
    rebased.forEach(recordEdit);
  }

  function startCreation(query: ActiveQuery) {
    if (creation || composition || !callbacks.canEdit()) {
      return false;
    }

    const start = view.state;
    const { campaign, path } = start.facet(noteContext) ?? context;

    const plan = planGeneralNote(
      { path, markdownLf: start.sliceDoc() },
      query,
      campaign.notes,
      campaign.generalNotesDirectory,
    );

    if (Result.isFailure(plan)) {
      return false;
    }

    const { fromUtf16: from, toUtf16: to, insertLf: insert } = plan.value.linkEdit;
    const changes = start.changes({ from, to, insert });

    const rendersLink =
      !touchesHiddenText(start, changes) &&
      projectEditorChanges(start, changes).inline.some(
        (span) =>
          span.kind === "link" &&
          span.range.fromUtf16 === from &&
          span.range.toUtf16 === from + insert.length,
      );

    if (!rendersLink) {
      view.dispatch({
        effects: pickerMessage.of("Choose a place in the note’s prose for this link."),
      });

      return true;
    }

    const pending: Creation = { start, later: [] };
    creation = pending;
    view.dispatch({ effects: suspendPicker.of(true) });
    void callbacks.onCreate(plan.value).then((link) => {
      if (creation === pending) {
        pending.result = { link };
        finishCreation();
      }
    });

    return true;
  }

  function runFormatting(action: FormattingAction, target: EditorView) {
    if (composition || target.composing || !callbacks.canEdit()) {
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

  function runPaste(input: ClipboardInput, target: EditorView) {
    if (composition || target.composing || !callbacks.canEdit()) {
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
    if (!composition && !target.composing && callbacks.canEdit()) {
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

  const picker = generalNotePicker(id, startCreation);

  function goState(target: EditorView): EditorGoState | undefined {
    if (target.root.activeElement !== target.contentDOM) {
      return undefined;
    }

    if (composition || target.composing || creation || picker.isActive(target.state)) {
      return { available: false };
    }

    const { head } = target.state.selection.main;
    const spans = readPfmProjection(target.state).inline;

    const link =
      spans.find(
        (span) => span.kind === "link" && span.range.fromUtf16 <= head && head < span.range.toUtf16,
      ) ?? spans.find((span) => span.kind === "link" && span.range.toUtf16 === head);

    return {
      available: true,
      target:
        link?.kind === "link" &&
        link.target.kind === "campaign-note" &&
        link.target.path !== snapshot.path
          ? link.target.path
          : undefined,
    };
  }

  const listShortcuts = [
    { shortcut: "Enter", action: "continue-list" },
    { shortcut: "Tab", action: "indent-list" },
    { shortcut: "Shift-Tab", action: "outdent-list" },
  ] as const;

  const state = EditorState.create({
    doc: snapshot.markdownLf,
    extensions: [
      editorLineEndings(snapshot.lineEndings),
      history(),
      keymap.of([
        ...[...formatShortcuts, ...listShortcuts].map(({ shortcut, action }) => ({
          key: shortcut,
          run: (view: EditorView) => runFormatting(action, view),
          preventDefault: shortcut.startsWith("Mod-"),
        })),
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      contextSlot.of(noteContext.of(context)),
      formattedNote(title),
      picker.extensions,
      EditorView.updateListener.of((update) => {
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
    dispatchTransactions(transactions, target) {
      // The pending request owns the next history entry. Undo and Redo resume
      // when the link or retained query is back in the live history.
      if (creation && transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"))) {
        return;
      }

      if (!callbacks.canEdit() && transactions.some((tr) => tr.docChanged)) {
        return;
      }

      const last = transactions.at(-1);

      const recordSelection =
        !composition &&
        last?.docChanged &&
        !last.isUserEvent("undo") &&
        !last.isUserEvent("redo") &&
        !last.startState.selection.map(last.changes, 1).eq(last.newSelection);

      // History otherwise infers the Redo selection by mapping the pre-edit range.
      target.update(
        recordSelection
          ? [...transactions, last.state.update({ selection: last.newSelection })]
          : transactions,
      );

      for (const tr of transactions) {
        if (tr.effects.some((effect) => effect.is(blockedEdit))) {
          callbacks.onBlockedEdit();
        }

        if (composition) {
          if (tr.docChanged) {
            composition.changes = composition.changes.compose(tr.changes);
          }
        } else if (creation) {
          if (tr.docChanged || tr.selection) {
            creation.later.push(tr);
          }
        } else {
          recordEdit(tr);
        }
      }
    },
  });

  function settle() {
    settleTimer = undefined;
    const staged = composition;
    composition = undefined;
    callbacks.onGoState(goState(view));

    if (!staged) {
      return;
    }

    const { selection, doc } = view.state;
    const changes = committedComposition(staged);

    if (doc.eq(staged.start.doc) && staged.changes.empty) {
      finishCreation();
      callbacks.onCompositionSettled();

      return;
    }

    const { scrollTop, scrollLeft } = view.scrollDOM;
    view.setState(staged.start);
    view.scrollDOM.scrollTop = scrollTop;
    view.scrollDOM.scrollLeft = scrollLeft;

    if (changes.length && !doc.eq(staged.start.doc)) {
      view.dispatch({
        changes,
        selection,
        annotations: isolateHistory.of("full"),
        userEvent: "input.type.compose.start",
      });
    }

    finishCreation();
    callbacks.onCompositionSettled();
  }

  function scheduleSettle() {
    clearTimeout(settleTimer);
    // WebKit can deliver the final DOM mutation after compositionend.
    settleTimer = setTimeout(settle);
  }

  view.contentDOM.addEventListener(
    "compositionstart",
    () => {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer);
        settleTimer = undefined;
        settle();
      }

      composition = {
        start: view.state,
        changes: ChangeSet.empty(view.state.doc.length),
        committed: false,
      };
      callbacks.onGoState(goState(view));
    },
    true,
  );
  view.contentDOM.addEventListener(
    "compositionend",
    (event) => {
      if (composition) {
        composition.committed = event.data !== "";
        scheduleSettle();
      }
    },
    true,
  );
  view.contentDOM.addEventListener(
    "beforeinput",
    (event) => {
      if (composition && !event.isComposing && event.inputType === "insertText") {
        composition.committed = true;
        scheduleSettle();
      }
    },
    true,
  );
  view.contentDOM.addEventListener("blur", () => {
    if (composition) {
      scheduleSettle();
    }
  });

  return {
    goState: () => goState(view),
    updateContext(context: NoteContext) {
      if (view.state.facet(noteContext)?.campaign !== context.campaign) {
        view.dispatch({ effects: contextSlot.reconfigure(noteContext.of(context)) });
      }
    },
    captureReturnPoint: () => captureReturnPoint(view, snapshot.path),
    restoreReturnPoint: (point: ReturnPoint) => restoreSelectionAndViewport(view, point),
    focusReturnPoint: (point: ReturnPoint) => focusRestoredPosition(view, point),
    insertTypedText(text: string) {
      const before = view.state.doc;

      view.dispatch({
        ...view.state.replaceSelection(text),
        scrollIntoView: true,
        userEvent: "input.type",
      });

      return view.state.doc !== before;
    },
    focus() {
      view.focus();
      callbacks.onGoState(goState(view));
    },
    runMenuAction(action: EditorMenuAction) {
      if (view.root.activeElement !== view.contentDOM) {
        return;
      }

      if (action.kind === "format") {
        runFormatting(action.action, view);
      } else {
        runPaste({ kind: "plain", text: action.text }, view);
      }
    },
    readDocument: () => ({
      markdownLf: view.state.sliceDoc(),
      projection: readPfmProjection(view.state),
    }),
    isComposing: () => composition !== undefined,
    isCreating: () => creation !== undefined,
    destroy: () => {
      creation = undefined;
      clearTimeout(settleTimer);
      view.destroy();
    },
  };
}
