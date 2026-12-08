import { toEditStep, applyEndings } from "../../drafts/source-edits";
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  Annotation,
  EditorState,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import type { EditStep, LineEnding } from "../../workspace/campaign-workspace";

export const restoreEndings = StateEffect.define<readonly LineEnding[]>();
export const suppliedEndings = Annotation.define<readonly LineEnding[]>();

type EndingState = { endings: readonly LineEnding[]; step?: EditStep };

function changesEndings(tr: Transaction) {
  let structural = false;

  tr.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    structural ||=
      insert.lines > 1 ||
      tr.startState.doc.lineAt(from).number !== tr.startState.doc.lineAt(to).number;
  });

  return structural;
}

export const endingState = StateField.define<EndingState>({
  create: () => ({ endings: [] }),
  update(value, tr) {
    const proposed = tr.effects.find((effect) => effect.is(restoreEndings))?.value;
    // History can be mapped across a committed rewrite that removes a line.
    const restored = proposed?.length === tr.newDoc.lines - 1 ? proposed : undefined;

    if (!tr.docChanged) return restored ? { endings: restored } : value;

    const step = toEditStep(
      { before: tr.startState.doc, after: tr.newDoc, changes: tr.changes },
      value.endings,
      restored,
      tr.annotation(suppliedEndings),
    );

    const endings =
      restored ??
      (changesEndings(tr) ? applyEndings(value.endings, tr.startState.doc, step) : value.endings);

    return { endings, step };
  },
});

export function editorLineEndings(initial: readonly LineEnding[]) {
  return [
    endingState.init(() => ({ endings: initial })),
    // Keep each structural edit together with its original line-ending layout.
    EditorState.transactionExtender.of((tr) =>
      changesEndings(tr) ? { annotations: isolateHistory.of("full") } : null,
    ),
    invertedEffects.of((tr) =>
      changesEndings(tr) ? [restoreEndings.of(tr.startState.field(endingState).endings)] : [],
    ),
  ];
}
