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

type HistoryEndings = {
  from: number;
  to: number;
  endings: readonly LineEnding[];
};

const restoreEndings = StateEffect.define<HistoryEndings>({
  map(value, changes) {
    const { from, to } = value;
    const start = changes.mapPos(from, 1);
    const end = changes.mapPos(to, from === to ? 1 : -1);

    return start <= end ? { ...value, from: start, to: end } : undefined;
  },
});

export const committedEndings = Annotation.define<readonly LineEnding[]>();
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

type ChangeRange = { from: number; to: number; fromAfter: number; toAfter: number };

function removedEndings(doc: Text, ranges: readonly ChangeRange[]) {
  const removed = new Set<number>();

  for (const { from, to } of ranges) {
    const end = doc.lineAt(to).number - 1;

    for (let index = doc.lineAt(from).number - 1; index < end; index += 1) {
      removed.add(index);
    }
  }

  return removed;
}

function inheritedEndings(
  doc: Text,
  endings: readonly LineEnding[],
  ranges: readonly ChangeRange[],
) {
  const removed = removedEndings(doc, ranges);

  return function nearestEnding({ from, to }: ChangeRange): LineEnding {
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
  };
}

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

function suppliedEndingReader(endings: readonly LineEnding[]) {
  let index = 0;

  return (count: number) => {
    const next = index + count;
    const lineEndings = endings.slice(index, next);
    index = next;

    return lineEndings;
  };
}

function historicEndingReader(tr: Transaction) {
  const effects = tr.effects.filter((effect) => effect.is(restoreEndings));
  const recovered = effects.map(({ value }) => value);

  return (range: ChangeRange, count: number) =>
    recovered.find(
      ({ from, to, endings }) => from === range.from && to === range.to && endings.length === count,
    )?.endings;
}

function editEndingReader(
  tr: Transaction,
  inherited: () => (range: ChangeRange) => LineEnding,
  restored?: readonly LineEnding[],
) {
  if (restored) {
    return (count: number, range: ChangeRange) => {
      const first = tr.newDoc.lineAt(range.fromAfter).number - 1;

      return restored.slice(first, first + count);
    };
  }

  const supplied = tr.annotation(suppliedEndings);

  if (supplied) {
    return suppliedEndingReader(supplied);
  }

  const nearest = inherited();
  const historical = historicEndingReader(tr);

  return (count: number, range: ChangeRange) => {
    if (!count) {
      return [];
    }

    return historical(range, count) ?? Array.from({ length: count }, () => nearest(range));
  };
}

function toEditStep(
  tr: Transaction,
  endingsBefore: readonly LineEnding[],
  restored?: readonly LineEnding[],
): EditStep {
  const ranges = sourceChanges(tr);

  const endingReader = editEndingReader(
    tr,
    () => inheritedEndings(tr.startState.doc, endingsBefore, ranges),
    restored,
  );

  const changes = ranges.map((range): RangeEdit => {
    const { from: fromUtf16, to: toUtf16, fromAfter, toAfter } = range;
    const insertLf = tr.newDoc.sliceString(fromAfter, toAfter);
    const count = tr.newDoc.lineAt(toAfter).number - tr.newDoc.lineAt(fromAfter).number;

    return { fromUtf16, toUtf16, insertLf, lineEndings: endingReader(count, range) };
  });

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
    const committed = tr.annotation(committedEndings);

    if (!tr.docChanged && committed) return { endings: committed };

    if (!tr.docChanged) {
      return value;
    }

    const step = toEditStep(tr, value.endings, committed);

    const endings =
      committed ??
      (changesEndings(tr) ? applyEndings(value.endings, tr.startState.doc, step) : value.endings);

    return { endings, step };
  },
});

function invertLineEndings(tr: Transaction) {
  if (!changesEndings(tr)) return [];

  const { doc } = tr.startState;
  const { endings } = tr.startState.field(endingState);

  return sourceChanges(tr).flatMap(({ from, to, fromAfter, toAfter }) => {
    const first = doc.lineAt(from).number - 1;
    const last = doc.lineAt(to).number - 1;

    return last === first
      ? []
      : [restoreEndings.of({ from: fromAfter, to: toAfter, endings: endings.slice(first, last) })];
  });
}

export function editorLineEndings(initial: readonly LineEnding[]) {
  return [
    endingState.init(() => ({ endings: initial })),
    // Keep each structural edit together with its original line-ending layout.
    EditorState.transactionExtender.of((tr) =>
      changesEndings(tr) ? { annotations: isolateHistory.of("full") } : null,
    ),
    invertedEffects.of(invertLineEndings),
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
