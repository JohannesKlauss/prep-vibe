import { invertedEffects, isolateHistory, undo } from "@codemirror/commands";
import { StateEffect, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Option } from "byenull";
import type { DeleteReceipt, DeletionId } from "./note-deletion-contract";

export type DeletionHistoryEntry = { receipt: DeleteReceipt; order: number };

type UndoAction = { kind: "writing" } | { kind: "restore"; deletionId: DeletionId };

export function chooseUndo(
  writingOrder: Option.Option<number>,
  deletion: Option.Option<{ id: DeletionId; order: number }>,
): Option.Option<UndoAction> {
  const writing: Option.Option<UndoAction> = Option.isSome(writingOrder)
    ? Option.some({ kind: "writing" })
    : Option.none();

  if (Option.isNone(deletion)) return writing;

  const restore = Option.some({ kind: "restore" as const, deletionId: deletion.value.id });

  if (Option.isNone(writingOrder)) return restore;

  return deletion.value.order > writingOrder.value ? restore : writing;
}

const writingOrder = StateEffect.define<number>();

export function orderedWritingHistory(nextOrder: () => number) {
  return invertedEffects.of((transaction) =>
    transaction.docChanged && !transaction.isUserEvent("undo")
      ? [writingOrder.of(nextOrder())]
      : [],
  );
}

export function nextWritingUndo(state: EditorState): Option.Option<number> {
  let order: number | undefined;

  // Inspect the transaction for the next CodeMirror group without applying it.
  // CodeMirror puts the newest inverse effects first when it joins typing.
  undo({
    state,
    dispatch: ({ effects }) => {
      order = effects.find((effect) => effect.is(writingOrder))?.value;
    },
  });

  return Option.some(order);
}

export function isolateWritingGroup(view: EditorView) {
  view.dispatch({ annotations: isolateHistory.of("full") });
}
