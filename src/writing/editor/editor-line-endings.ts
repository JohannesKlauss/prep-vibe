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

type HistoryInsertion = { at: number; lineEndings: readonly LineEnding[] };

const historyEndings = StateEffect.define<readonly HistoryInsertion[]>({
  map(insertions, changes) {
    return insertions.map(({ at, lineEndings }) => ({
      at: changes.mapPos(at, 1),
      lineEndings,
    }));
  },
});

function inverseEndings(tr: Transaction) {
  const insertions: HistoryInsertion[] = [];
  const { doc } = tr.startState;
  const { endings } = tr.startState.field(endingState);

  tr.changes.iterChanges((from, to, newFrom) => {
    const first = doc.lineAt(from).number - 1;
    const last = doc.lineAt(to).number - 1;

    if (first < last) insertions.push({ at: newFrom, lineEndings: endings.slice(first, last) });
  });

  return insertions.length ? [historyEndings.of(insertions)] : [];
}

function restoreHistoryEndings(tr: Transaction, step: EditStep): EditStep {
  const insertions = tr.effects.find((effect) => effect.is(historyEndings))?.value;

  if (!insertions) return step;

  const mappedEndings = new Map<number, LineEnding[]>();

  for (const { at, lineEndings } of insertions) {
    const mapped = mappedEndings.get(at);

    if (mapped) mapped.push(...lineEndings);
    else mappedEndings.set(at, [...lineEndings]);
  }

  return {
    changes: step.changes.map((change) => {
      const restored = mappedEndings.get(change.fromUtf16);

      return restored?.length === change.lineEndings.length
        ? { ...change, lineEndings: restored }
        : change;
    }),
  };
}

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
    const restored = tr.effects.find((effect) => effect.is(restoreEndings))?.value;

    if (!tr.docChanged) return restored ? { endings: restored } : value;

    const inherited = toEditStep(
      { before: tr.startState.doc, after: tr.newDoc, changes: tr.changes },
      value.endings,
      restored,
      tr.annotation(suppliedEndings),
    );

    const step = restoreHistoryEndings(tr, inherited);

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
    invertedEffects.of(inverseEndings),
  ];
}
