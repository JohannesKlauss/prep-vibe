import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { ChangeSet, EditorState, type ChangeSpec } from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view";
import type { EditStep, LineEnding, Snapshot } from "./campaign-workspace";
import { editorLineEndings, endingState, pastedEndings } from "./editor-line-endings";
import {
  blockedEdit,
  firstVisiblePosition,
  formattedNote,
  readPfmProjection,
} from "./editor-projection";
import type { NoteContext } from "./pfm";

type Composition = {
  start: EditorState;
  changes: ChangeSet;
  committed: boolean;
};

type EditorCallbacks = {
  onEdit: (step: EditStep) => void;
  onBlockedEdit: () => void;
  canEdit: () => boolean;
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

function pastePlainText(event: ClipboardEvent, view: EditorView) {
  const text = event.clipboardData?.getData("text/plain");

  if (!text) {
    return false;
  }

  const endings: LineEnding[] = [];

  const normalized = text.replace(/\r\n|\r|\n/g, (ending) => {
    endings.push(ending === "\r\n" ? "crlf" : ending === "\r" ? "cr" : "lf");

    return "\n";
  });

  view.dispatch({
    ...view.state.replaceSelection(normalized),
    annotations: [pastedEndings.of(endings), isolateHistory.of("full")],
    userEvent: "input.paste",
    scrollIntoView: true,
  });

  return true;
}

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
  snapshot: Snapshot,
  context: NoteContext,
  title: string | undefined,
  callbacks: EditorCallbacks,
) {
  let composition: Composition | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const state = EditorState.create({
    doc: snapshot.markdownLf,
    extensions: [
      editorLineEndings(snapshot.lineEndings),
      history(),
      keymap.of([...historyKeymap, ...defaultKeymap]),
      formattedNote(context, title),
      drawSelection(),
      EditorView.lineWrapping,
      placeholder("Start writing…"),
      editorTheme,
      EditorView.contentAttributes.of({ "aria-label": "Campaign note" }),
      EditorView.domEventHandlers({ paste: pastePlainText }),
    ],
  });

  const view = new EditorView({
    state: state.update({ selection: { anchor: firstVisiblePosition(state) } }).state,
    parent,
    dispatchTransactions(transactions, target) {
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

        if (!tr.docChanged) {
          continue;
        }

        if (composition) {
          composition.changes = composition.changes.compose(tr.changes);
        } else {
          const step = tr.state.field(endingState).step;

          if (step) {
            callbacks.onEdit(step);
          }
        }
      }
    },
  });

  function settle() {
    settleTimer = undefined;
    const staged = composition;
    composition = undefined;

    if (!staged) {
      return;
    }

    const { selection, doc } = view.state;
    const changes = committedComposition(staged);

    if (doc.eq(staged.start.doc) && staged.changes.empty) {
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
    focus: () => view.focus(),
    readDocument: () => ({
      markdownLf: view.state.sliceDoc(),
      projection: readPfmProjection(view.state),
    }),
    isComposing: () => composition !== undefined,
    destroy: () => {
      clearTimeout(settleTimer);
      view.destroy();
    },
  };
}
