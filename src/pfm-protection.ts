import { markerEnd, metadataEnd, protectedComments, wholeCommentLine } from "./note-protection";
import { range, type SourceRange } from "./pfm-tree";

function concealedRanges(source: string, marker: number): readonly SourceRange[] {
  const ranges = protectedComments(source).map((comment) => {
    const { from, to } = wholeCommentLine(source, comment);

    return range(from, to);
  });

  if (marker) {
    ranges.unshift(range(0, marker));
  }

  return ranges;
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

export function protectPfm(source: string) {
  const end = markerEnd(source) || metadataEnd(source);
  const ranges = concealedRanges(source, end);
  const unfinishedDelimiter = end > 0 && end === source.length && !source.endsWith("\n");

  return {
    ranges,
    visibleStart: visibleStart(ranges),
    visibleEndpoint: (position: number) => visibleEndpoint(position, ranges),
    blocksEdit(change: SourceRange, insertsBeforeLineBreak: boolean) {
      const joinsDelimiter =
        unfinishedDelimiter && change.fromUtf16 === end && insertsBeforeLineBreak;

      return joinsDelimiter || ranges.some((hidden) => overlapsChange(change, hidden));
    },
  } as const;
}
