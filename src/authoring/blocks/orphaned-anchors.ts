import type { EditorState, Transaction } from "@codemirror/state";
import { Option } from "byenull";
import { readPfmProjection } from "../../writing/editor/editor-pfm-state";
import type { BlockTarget } from "./pfm-blocks";

function removesPassage(state: EditorState, target: BlockTarget, from: number, to: number) {
  const { fromUtf16: start, toUtf16: end } = target.range;

  return (
    start <= from &&
    from < end &&
    !state.sliceDoc(start, from).trim() &&
    (end <= to || !state.sliceDoc(to, end).trim())
  );
}

export function separateOrphanedAnchors(tr: Transaction) {
  const { startState } = tr;

  const anchored = readPfmProjection(startState).passages.targets.filter(({ anchor }) =>
    Option.isSome(anchor),
  );

  const separators: { from: number; insert: string }[] = [];

  if (!anchored.length) {
    return separators;
  }

  tr.changes.iterChanges((from, to, after, _toAfter, insert) => {
    if (
      insert.toString().trim() ||
      !anchored.some((target) => removesPassage(startState, target, from, to))
    ) {
      return;
    }

    const remaining = tr.newDoc.lineAt(after);

    if (remaining.text.trim() || remaining.to === tr.newDoc.length) {
      separators.push({ from: after, insert: "\n" });
    }
  });

  return separators;
}
