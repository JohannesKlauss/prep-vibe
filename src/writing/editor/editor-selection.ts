import { EditorSelection, EditorState, Prec, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { replaceSelectedText } from "./editor-commands";
import { readPfmDocument } from "./editor-pfm-state";

function selectEditableText(view: EditorView) {
  const { state } = view;
  const { protection } = readPfmDocument(state);

  const ranges = protection
    .editableRanges()
    .map(({ fromUtf16, toUtf16 }) => EditorSelection.range(fromUtf16, toUtf16));

  const selection = ranges.length
    ? EditorSelection.create(ranges, ranges.length - 1)
    : EditorSelection.cursor(state.doc.length);

  view.dispatch({ selection, userEvent: "select" });

  return true;
}

function copyEditableText(text: string, state: EditorState) {
  const { main, ranges } = state.selection;

  if (main.empty && !readPfmDocument(state).protection.editableRanges().length) return "";

  if (ranges.length === 1) return text;

  const parts = ranges
    .filter((range) => !range.empty)
    .map(({ from, to }) => state.sliceDoc(from, to));

  return text === parts.join(state.lineBreak) ? parts.join("") : text;
}

function replaceEditableText(view: EditorView, text: string) {
  const { ranges } = view.state.selection;

  if (view.composing || ranges.length === 1) return false;

  if (ranges.some((range) => range.empty)) return false;

  view.dispatch({
    ...replaceSelectedText(view.state, text),
    userEvent: "input.type",
    scrollIntoView: true,
  });

  return true;
}

function replaceWithNewline(view: EditorView) {
  return replaceEditableText(view, view.state.lineBreak);
}

function collapseCarets(tr: Transaction) {
  const { main, ranges } = tr.newSelection;

  if (!main.empty) return tr;

  if (tr.isUserEvent("delete") && tr.docChanged) {
    const { visibleStart } = readPfmDocument(tr.state).protection;
    const anchor = Math.max(main.head, visibleStart);

    if (ranges.length > 1 || anchor !== main.head) {
      return [tr, { selection: { anchor }, sequential: true }];
    }
  }

  if (tr.isUserEvent("select") && ranges.length > 1) {
    return [tr, { selection: main, sequential: true }];
  }

  return tr;
}

export const editableSelection = [
  Prec.high(
    keymap.of([
      { key: "Mod-a", run: selectEditableText },
      { key: "Enter", run: replaceWithNewline, shift: replaceWithNewline },
    ]),
  ),
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(() => false),
  EditorView.clipboardOutputFilter.of(copyEditableText),
  EditorView.inputHandler.of((view, _from, _to, text) => replaceEditableText(view, text)),
  EditorState.transactionFilter.of(collapseCarets),
];
