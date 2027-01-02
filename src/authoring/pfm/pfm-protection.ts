import { markerEnd, metadataEnd, wholeStandaloneLine } from "./note-protection";
import { blockAnchorFromComment } from "../blocks/pfm-blocks";
import { range, type SourceRange } from "./pfm-tree";

function concealedRanges(source: string, marker: number, comments: readonly SourceRange[]) {
  const ranges = marker ? [range(0, marker)] : [];

  for (const { fromUtf16: start, toUtf16: end } of comments) {
    if (start < marker || blockAnchorFromComment(source.slice(start, end))) continue;

    const { from, to } = wholeStandaloneLine(source, { from: start, to: end });
    ranges.push(range(Math.max(marker, from), to));
  }

  return ranges;
}

function editableRanges(length: number, protectedRanges: readonly SourceRange[]) {
  const editable: SourceRange[] = [];
  let start = 0;

  for (const { fromUtf16, toUtf16 } of protectedRanges) {
    if (start < fromUtf16) editable.push(range(start, fromUtf16));
    start = Math.max(start, toUtf16);
  }

  if (start < length) editable.push(range(start, length));

  return editable;
}

function visibleStart(ranges: readonly SourceRange[]) {
  let position = 0;

  for (const { fromUtf16, toUtf16 } of ranges) {
    if (fromUtf16 !== position) {
      break;
    }

    position = toUtf16;
  }

  return position;
}

function overlapsChange(change: SourceRange, hidden: SourceRange) {
  const { fromUtf16: from, toUtf16: to } = change;

  if (from >= hidden.toUtf16) {
    return false;
  }

  const atStart = from === 0 && to === 0;

  return to > hidden.fromUtf16 || (atStart && hidden.fromUtf16 === 0);
}

function visibleEndpoint(position: number, ranges: readonly SourceRange[]) {
  const hidden = ranges.find(
    ({ fromUtf16, toUtf16 }) => fromUtf16 < position && position < toUtf16,
  );

  if (!hidden) {
    return position;
  }

  const { fromUtf16, toUtf16 } = hidden;

  return position - fromUtf16 < toUtf16 - position ? fromUtf16 : toUtf16;
}

export function protectPfm(
  source: string,
  comments: readonly SourceRange[],
  anchorRanges: readonly SourceRange[],
) {
  const end = markerEnd(source) || metadataEnd(source);
  const base = concealedRanges(source, end, comments);

  const ranges = anchorRanges.length
    ? [...base, ...anchorRanges].sort((a, b) => a.fromUtf16 - b.fromUtf16)
    : base;

  const unfinishedDelimiter = end > 0 && end === source.length && !source.endsWith("\n");

  return {
    ranges,
    editableRanges: () => editableRanges(source.length, ranges),
    visibleStart: visibleStart(ranges),
    visibleEndpoint: (position: number) => visibleEndpoint(position, ranges),
    blocksEdit(change: SourceRange, insertsBeforeLineBreak: boolean) {
      const joinsDelimiter =
        unfinishedDelimiter && change.fromUtf16 === end && insertsBeforeLineBreak;

      return joinsDelimiter || ranges.some((hidden) => overlapsChange(change, hidden));
    },
  } as const;
}
