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

function replaceEditableText(view: EditorView, _from: number, _to: number, text: string) {
  const { state } = view;
  const { ranges, main } = state.selection;

  if (view.composing || ranges.length === 1) return false;

  if (ranges.some((range) => range.empty)) return false;

  const changes = state.changes(replaceSelectedText(state, text));
  view.dispatch({
    changes,
    selection: { anchor: changes.mapPos(main.to, 1) },
    userEvent: "input.type",
    scrollIntoView: true,
  });

  return true;
}

function collapseDeletedSelection(tr: Transaction) {
  if (!tr.isUserEvent("delete") || tr.newSelection.ranges.length === 1) return tr;

  return [tr, { selection: tr.newSelection.main, sequential: true }];
}

export const editableSelection = [
  Prec.high(keymap.of([{ key: "Mod-a", run: selectEditableText }])),
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(() => false),
  EditorView.clipboardOutputFilter.of(copyEditableText),
  EditorView.inputHandler.of(replaceEditableText),
  EditorState.transactionFilter.of(collapseDeletedSelection),
];
