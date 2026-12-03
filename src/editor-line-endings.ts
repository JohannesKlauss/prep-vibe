import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  Annotation,
  EditorState,
  StateEffect,
  StateField,
  type ChangeSpec,
  type Text,
  type Transaction,
} from "@codemirror/state";
import type { EditStep, LineEnding, RangeEdit, Snapshot } from "./campaign-workspace";

const restoreEndings = StateEffect.define<readonly LineEnding[]>();
export const suppliedEndings = Annotation.define<readonly LineEnding[]>();

export function planEditStep(tr: Transaction) {
  return toEditStep(tr, tr.startState.field(endingState).endings);
}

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

function nearestEnding(
  doc: Text,
  endings: readonly LineEnding[],
  removed: ReadonlySet<number>,
  from: number,
  to: number,
): LineEnding {
  let left = doc.lineAt(from).number - 2;
  let right = doc.lineAt(to).number - 1;

  while (left >= 0 && removed.has(left)) {
    left -= 1;
  }

  while (right < endings.length && removed.has(right)) {
    right += 1;
  }

  const before = left < 0 ? Infinity : from - doc.line(left + 1).to - 1;
  const after = right >= endings.length ? Infinity : doc.line(right + 1).to - to;

  return (before <= after ? endings[left] : endings[right]) ?? "lf";
}

type ChangeRange = { from: number; to: number; fromAfter: number; toAfter: number };

function splitsSurrogate(doc: Text, offset: number) {
  return (
    offset > 0 &&
    offset < doc.length &&
    (doc.sliceString(offset - 1, offset + 1).codePointAt(0) ?? 0) > 0xffff
  );
}

function sourceChanges(tr: Transaction) {
  const ranges: ChangeRange[] = [];
  const before = tr.startState.doc;

  tr.changes.iterChangedRanges((from, to, fromAfter, toAfter) => {
    // A browser text-service diff can share one half of two different characters.
    // Send the complete code points on either side of the edit over IPC.
    const left = Number(splitsSurrogate(before, from) || splitsSurrogate(tr.newDoc, fromAfter));
    const right = Number(splitsSurrogate(before, to) || splitsSurrogate(tr.newDoc, toAfter));

    const range = {
      from: from - left,
      to: to + right,
      fromAfter: fromAfter - left,
      toAfter: toAfter + right,
    };

    const previous = ranges.at(-1);

    if (previous && previous.to >= range.from) {
      previous.to = Math.max(previous.to, range.to);
      previous.toAfter = Math.max(previous.toAfter, range.toAfter);
    } else {
      ranges.push(range);
    }
  });

  return ranges;
}

function toEditStep(
  tr: Transaction,
  endingsBefore: readonly LineEnding[],
  restored?: readonly LineEnding[],
): EditStep {
  const doc = tr.startState.doc;
  const removed = new Set<number>();
  const supplied = tr.annotation(suppliedEndings);
  let suppliedCount = 0;

  const ranges = sourceChanges(tr);

  for (const { from, to } of ranges) {
    const end = doc.lineAt(to).number - 1;

    for (let index = doc.lineAt(from).number - 1; index < end; index += 1) {
      removed.add(index);
    }
  }

  const changes: RangeEdit[] = [];

  for (const { from: fromUtf16, to: toUtf16, fromAfter, toAfter } of ranges) {
    const insertLf = tr.newDoc.sliceString(fromAfter, toAfter);
    const count = tr.newDoc.lineAt(toAfter).number - tr.newDoc.lineAt(fromAfter).number;
    let lineEndings: readonly LineEnding[] = [];

    if (count && restored) {
      const first = tr.newDoc.lineAt(fromAfter).number - 1;
      lineEndings = restored.slice(first, first + count);
    } else if (count && supplied) {
      lineEndings = supplied.slice(suppliedCount, suppliedCount + count);
      suppliedCount += count;
    } else if (count) {
      const ending = nearestEnding(doc, endingsBefore, removed, fromUtf16, toUtf16);
      lineEndings = Array.from({ length: count }, () => ending);
    }

    changes.push({ fromUtf16, toUtf16, insertLf, lineEndings });
  }

  return { changes };
}

function applyEndings(before: readonly LineEnding[], doc: Text, step: EditStep) {
  const endings: LineEnding[] = [];
  let previous = 0;

  for (const change of step.changes) {
    const from = doc.lineAt(change.fromUtf16).number - 1;

    for (let index = previous; index < from; index += 1) {
      endings.push(before[index]);
    }

    for (const ending of change.lineEndings) {
      endings.push(ending);
    }

    previous = doc.lineAt(change.toUtf16).number - 1;
  }

  return endings.concat(before.slice(previous));
}

export const endingState = StateField.define<EndingState>({
  create: () => ({ endings: [] }),
  update(value, tr) {
    if (!tr.docChanged) {
      return value;
    }

    const restored = tr.effects.find((effect) => effect.is(restoreEndings))?.value;
    const step = toEditStep(tr, value.endings, restored);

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

export function stageSourceChanges(
  source: Pick<Snapshot, "markdownLf" | "lineEndings">,
  changes: ChangeSpec,
) {
  const state = EditorState.create({
    doc: source.markdownLf,
    extensions: editorLineEndings(source.lineEndings),
  });

  const next = state.update({ changes }).state;
  const { endings, step } = next.field(endingState);

  return { markdownLf: next.sliceDoc(), lineEndings: endings, step };
}
