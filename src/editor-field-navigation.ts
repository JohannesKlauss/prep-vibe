import { EditorSelection, Prec, type EditorState, type Transaction } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { readPfmProjection } from "./editor-pfm-state";
import { fieldGapAt, findFieldRow } from "./pfm-field-positions";

export function selectedFieldValue(state: EditorState) {
  const { from, to } = state.selection.main;

  const row = findFieldRow(readPfmProjection(state), from, to);

  return row && to <= row.label.toUtf16 ? row.value : undefined;
}

function acrossFieldGap(state: EditorState, forward: boolean) {
  const { head, empty } = state.selection.main;

  if (!empty) {
    return undefined;
  }

  const gap = fieldGapAt(readPfmProjection(state), head);
  const destination = forward ? gap?.toUtf16 : gap?.fromUtf16;

  return destination !== undefined && destination !== head
    ? EditorSelection.cursor(destination, 1)
    : undefined;
}

function moveAcrossFieldGap(view: EditorView, forward: boolean) {
  const selection = acrossFieldGap(view.state, forward);

  if (!selection) {
    return false;
  }

  view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });

  return true;
}

export const fieldNavigation = Prec.high(
  keymap.of([
    { key: "ArrowLeft", run: (view) => moveAcrossFieldGap(view, false) },
    { key: "ArrowRight", run: (view) => moveAcrossFieldGap(view, true) },
  ]),
);

export function selectionForFieldBoundaryDeletion(tr: Transaction) {
  if (tr.isUserEvent("delete.backward")) {
    return acrossFieldGap(tr.startState, false);
  }

  if (tr.isUserEvent("delete.forward")) {
    return acrossFieldGap(tr.startState, true);
  }
}
