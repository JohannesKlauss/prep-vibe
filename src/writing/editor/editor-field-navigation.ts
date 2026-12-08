import { EditorSelection, Prec, type EditorState, type Transaction } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { readPfmProjection } from "./editor-pfm-state";
import { fieldGapAt, findField } from "../../authoring/pfm/pfm-field-positions";

export function fieldTabTarget(state: EditorState, forward: boolean) {
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(to);
  const contentEnd = line.from + line.text.trimEnd().length;

  const field = findField(
    readPfmProjection(state),
    Math.min(from, contentEnd),
    Math.min(to, contentEnd),
  );

  if (!field) {
    return undefined;
  }

  const { row, kind, rows, index } = field;

  if (forward && to <= row.label.toUtf16) {
    return row.value;
  }

  if (kind === "stat-sheet") {
    const next = index + (forward ? 1 : -1);

    return next >= 0 && next < rows.length ? rows[next].value : "leave-editor";
  }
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
