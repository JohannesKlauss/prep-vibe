import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import type { EditStep, LineEnding, RangeEdit, Snapshot } from "../workspace/campaign-workspace";

type ChangeRange = { from: number; to: number; fromAfter: number; toAfter: number };

export type SourceText = Pick<Snapshot, "markdownLf" | "lineEndings" | "hasBom">;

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

type ChangedText = { before: Text; after: Text; changes: ChangeSet };

function sourceChanges(edit: ChangedText) {
  const ranges: ChangeRange[] = [];
  const { before, after } = edit;

  edit.changes.iterChangedRanges((from, to, fromAfter, toAfter) => {
    // A browser text-service diff can share one half of two different characters.
    // Send the complete code points on either side of the edit over IPC.
    const left = Number(splitsSurrogate(before, from) || splitsSurrogate(after, fromAfter));
    const right = Number(splitsSurrogate(before, to) || splitsSurrogate(after, toAfter));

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

function editEndingReader(
  after: Text,
  inherited: () => (range: ChangeRange) => LineEnding,
  restored?: readonly LineEnding[],
  supplied?: readonly LineEnding[],
) {
  if (restored) {
    return (count: number, range: ChangeRange) => {
      const first = after.lineAt(range.fromAfter).number - 1;

      return restored.slice(first, first + count);
    };
  }

  if (supplied) {
    return suppliedEndingReader(supplied);
  }

  const nearest = inherited();

  return (count: number, range: ChangeRange) => {
    if (!count) {
      return [];
    }

    const ending = nearest(range);

    return Array.from({ length: count }, () => ending);
  };
}

export function toEditStep(
  edit: ChangedText,
  endingsBefore: readonly LineEnding[],
  restored?: readonly LineEnding[],
  supplied?: readonly LineEnding[],
): EditStep {
  const ranges = sourceChanges(edit);

  const endingReader = editEndingReader(
    edit.after,
    () => inheritedEndings(edit.before, endingsBefore, ranges),
    restored,
    supplied,
  );

  const changes = ranges.map((range): RangeEdit => {
    const { from: fromUtf16, to: toUtf16, fromAfter, toAfter } = range;
    const insertLf = edit.after.sliceString(fromAfter, toAfter);
    const count = edit.after.lineAt(toAfter).number - edit.after.lineAt(fromAfter).number;

    return { fromUtf16, toUtf16, insertLf, lineEndings: endingReader(count, range) };
  });

  return { changes };
}

export function applyEndings(before: readonly LineEnding[], doc: Text, step: EditStep) {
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

export function stageSourceChanges(source: SourceText, changes: ChangeSpec) {
  const before = Text.of(source.markdownLf.split("\n"));
  const changeSet = ChangeSet.of(changes, before.length);
  const after = changeSet.apply(before);

  const step = changeSet.empty
    ? undefined
    : toEditStep({ before, after, changes: changeSet }, source.lineEndings);

  const lineEndings = step ? applyEndings(source.lineEndings, before, step) : source.lineEndings;

  return { markdownLf: after.toString(), lineEndings, hasBom: source.hasBom, step };
}

export function applySourceEditStep(source: SourceText, step: EditStep): SourceText | undefined {
  const before = Text.of(source.markdownLf.split("\n"));

  if (source.lineEndings.length !== before.lines - 1) return;

  const edits: ChangeSpec[] = [];
  let end = 0;

  for (const { fromUtf16: from, toUtf16: to, insertLf: insert } of step.changes) {
    if (from < end || to < from) return;

    if (to > before.length) return;

    edits.push({ from, to, insert });
    end = to;
  }

  return {
    markdownLf: ChangeSet.of(edits, before.length).apply(before).toString(),
    lineEndings: applyEndings(source.lineEndings, before, step),
    hasBom: source.hasBom,
  };
}

const byteOrderMark = "\uFEFF";
const persistedEnding: Record<LineEnding, string> = { lf: "\n", crlf: "\r\n", cr: "\r" };

export function persistedText({ markdownLf, lineEndings, hasBom }: SourceText) {
  const lines = markdownLf.split("\n");

  if (lineEndings.length !== lines.length - 1) return;

  for (const [index, ending] of lineEndings.entries()) lines[index] += persistedEnding[ending];

  return (hasBom ? byteOrderMark : "") + lines.join("");
}

function mayConsumeLeadingMarker({ markdownLf, hasBom }: SourceText) {
  return hasBom !== true && markdownLf.startsWith(byteOrderMark);
}

export function mayDecodeDifferently(source: SourceText) {
  return mayConsumeLeadingMarker(source) || source.lineEndings.includes("cr");
}

export function reopenedText(source: SourceText) {
  // Without provenance a first authored marker may or may not be retained after a cold read.
  if (source.hasBom === undefined && mayConsumeLeadingMarker(source)) return;

  return persistedText(source)
    ?.replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
}

function joinsOnDisk(first: LineEnding | undefined, second: LineEnding | undefined) {
  return first === "cr" && second === "lf";
}

export function offsetsAfterReopen(source: SourceText) {
  const { markdownLf, lineEndings } = source;
  const removed = mayConsumeLeadingMarker(source) ? [0] : [];
  let start = 0;

  for (const [index, line] of markdownLf.split("\n").entries()) {
    // The disk decoder treats a CR followed immediately by an LF as one ending.
    if (!line && joinsOnDisk(lineEndings[index - 1], lineEndings[index])) {
      removed.push(start);
    }

    start += line.length + 1;
  }

  return (offset: number) => offset - removed.reduce((shift, at) => shift + Number(at < offset), 0);
}
