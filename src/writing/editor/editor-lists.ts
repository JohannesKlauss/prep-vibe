import {
  countColumn,
  type ChangeSet,
  type ChangeSpec,
  type EditorState,
  type Line,
  type SelectionRange,
} from "@codemirror/state";
import { projectEditorChanges, readPfmProjection } from "./editor-pfm-state";
import type { ListItem, PfmProjection } from "../../authoring/pfm/pfm";
import type { LineEnding } from "../../workspace/campaign-workspace";
import { endingState } from "./editor-line-endings";

type ListChange = {
  changes: ChangeSpec;
  selection?: { anchor: number; head: number };
  endings?: readonly LineEnding[];
};

type ListAction = "continue-list" | "indent-list" | "outdent-list";

const emptyMarker = /^([ \t]*)((?:[-+*]|\d+[.)])[ \t]+)(?:\[[ xX]\][ \t]*)?$/;

function listItems(state: EditorState) {
  return readPfmProjection(state).blocks.filter(
    (block): block is ListItem => block.kind === "list-item",
  );
}

function currentItem(items: readonly ListItem[], at: number) {
  return items.findLast(({ range }) => range.fromUtf16 <= at && at <= range.toUtf16);
}

function markerColumn(state: EditorState, item: ListItem, end = false) {
  const { fromUtf16, toUtf16 } = item.marker;
  const line = state.doc.lineAt(fromUtf16);

  return countColumn(state.sliceDoc(line.from, end ? toUtf16 : fromUtf16), state.tabSize);
}

function emptyListMarker(state: EditorState, items: ListItem[], line: Line) {
  const marker = emptyMarker.exec(line.text);

  if (!marker || !marker[1]) {
    return marker;
  }

  const column = countColumn(marker[1], state.tabSize);

  const previous =
    currentItem(items, line.to) ?? items.findLast((item) => item.range.toUtf16 < line.from);

  if (!previous) {
    return null;
  }

  const gap = state.sliceDoc(Math.min(previous.range.toUtf16, line.from), line.from);

  if (gap.trim()) {
    return null;
  }

  const columns = [markerColumn(state, previous), markerColumn(state, previous, true)];

  return columns.includes(column) ? marker : null;
}

function continuationPrefix(state: EditorState, item: ListItem, selection: SelectionRange) {
  const { fromUtf16, toUtf16 } = item.marker;
  const start = state.doc.lineAt(fromUtf16);
  const task = /^\[[ xX]\][ \t]+/.exec(state.sliceDoc(toUtf16, start.to));

  if (selection.from < toUtf16 + (task?.[0].length ?? 0)) {
    return undefined;
  }

  const indent = state.sliceDoc(start.from, fromUtf16);
  const marker = state.sliceDoc(fromUtf16, toUtf16);
  const ordered = /^(\d+)([.)][ \t]+)$/.exec(marker);
  const next = ordered ? Number(ordered[1]) + 1 + ordered[2] : marker;

  return "\n" + indent + next + (task ? "[ ] " : "");
}

function visibleListSelection(selection: SelectionRange, inline: PfmProjection["inline"]) {
  const { from, to } = selection;

  if (from !== to) {
    return { from, to };
  }

  let caret = from;

  for (const span of inline) {
    if (span.content.fromUtf16 === caret) {
      caret = span.range.fromUtf16;
    } else if (span.content.toUtf16 === caret) {
      caret = span.range.toUtf16;
    }
  }

  return { from: caret, to: caret };
}

function continuationWhitespace(
  state: EditorState,
  line: Line,
  range: { from: number; to: number },
) {
  const { from, to } = range;

  return {
    left: /[ \t]*$/.exec(state.sliceDoc(line.from, from))?.[0] ?? "",
    right: /^[ \t]*/.exec(state.sliceDoc(to, line.to))?.[0] ?? "",
  };
}

function insertContinuation(
  state: EditorState,
  selection: SelectionRange,
  line: Line,
  prefix: string,
) {
  const { inline } = readPfmProjection(state);
  const range = visibleListSelection(selection, inline);
  const { from, to } = range;

  const crossing = inline.filter(({ content }) => content.fromUtf16 < from && to < content.toUtf16);

  const { left, right } = crossing.length
    ? continuationWhitespace(state, line, range)
    : { left: "", right: "" };

  const closer = crossing
    .toReversed()
    .map(({ range, content }) => state.sliceDoc(content.toUtf16, range.toUtf16))
    .join("");

  const opener = crossing
    .map(({ range, content }) => state.sliceDoc(range.fromUtf16, content.fromUtf16))
    .join("");

  const insert = closer + left + prefix + right + opener;
  const caret = from - left.length + insert.length;

  return {
    changes: { from: from - left.length, to: to + right.length, insert },
    selection: { anchor: caret, head: caret },
  };
}

function continueList(state: EditorState, items: ListItem[]) {
  const selection = state.selection.main;
  const { from, to } = selection;
  const line = state.doc.lineAt(from);

  if (state.doc.lineAt(to).number !== line.number) {
    return undefined;
  }

  const empty = emptyListMarker(state, items, line);

  if (empty && from === line.to) {
    return {
      changes: { from: line.from, to: line.to },
      selection: { anchor: line.from, head: line.from },
    };
  }

  const item = currentItem(items, from);

  if (!item || to > item.range.toUtf16) {
    return undefined;
  }

  const prefix = continuationPrefix(state, item, selection);

  return prefix ? insertContinuation(state, selection, line, prefix) : undefined;
}

function itemLastLine(state: EditorState, item: ListItem) {
  return state.doc.lineAt(Math.max(item.marker.fromUtf16, item.range.toUtf16 - 1));
}

function indentationChanges(state: EditorState, item: ListItem, offset: number) {
  const column = markerColumn(state, item);
  const start = state.doc.lineAt(item.marker.fromUtf16).number;
  const end = itemLastLine(state, item).number;
  const changes = [];

  for (let number = start; number <= end; number += 1) {
    const line = state.doc.line(number);

    if (line.text.trim()) {
      const indent = /^[ \t]*/.exec(line.text)?.[0] ?? "";
      const width = countColumn(indent, state.tabSize);

      if (width < column) {
        return undefined;
      }

      changes.push({
        from: line.from,
        to: line.from + indent.length,
        insert: " ".repeat(width + offset),
      });
    }
  }

  return changes;
}

function emptySelectedItem(
  state: EditorState,
  line: Line,
  marker: RegExpExecArray,
  previous?: ListItem,
) {
  const fromUtf16 = line.from + marker[1].length;
  const indent = countColumn(marker[1], state.tabSize);
  const sibling = previous && markerColumn(state, previous) === indent;

  return {
    kind: "list-item",
    range: { fromUtf16, toUtf16: line.to },
    marker: { fromUtf16, toUtf16: fromUtf16 + marker[2].length },
    ordered: /^\d/.test(marker[2]),
    listFrom: sibling ? previous.listFrom : line.from,
    parentFrom: previous ? (sibling ? previous.parentFrom : previous.range.fromUtf16) : null,
  } satisfies ListItem;
}

function selectedItemWithoutMarker(state: EditorState, items: ListItem[], first: Line, last: Line) {
  const current = currentItem(items, state.selection.main.from);
  const empty = emptyListMarker(state, items, first);

  if (!empty || first.number !== last.number) {
    return current;
  }

  const previous =
    current ??
    items.findLast(
      (item) =>
        item.range.toUtf16 < first.from && !state.sliceDoc(item.range.toUtf16, first.from).trim(),
    );

  return emptySelectedItem(state, first, empty, previous);
}

function selectedItems(state: EditorState, items: ListItem[], first: Line, last: Line) {
  const selected = items.filter(
    ({ marker }) => first.from <= marker.fromUtf16 && marker.fromUtf16 <= last.to,
  );

  if (!selected.length) {
    const item = selectedItemWithoutMarker(state, items, first, last);

    return item ? [item] : [];
  }

  return selected.filter(
    (item, index) =>
      !selected.slice(0, index).some((other) => other.range.toUtf16 >= item.range.toUtf16),
  );
}

function indentItems(state: EditorState, items: ListItem[], selected: ListItem[]) {
  const changes = [];
  let previous: ListItem | undefined;
  let previousTarget: number | undefined;

  for (const item of selected) {
    const sibling = items.findLast(
      (other) => other.listFrom === item.listFrom && other.range.fromUtf16 < item.range.fromUtf16,
    );

    const target =
      sibling === previous ? previousTarget : sibling && markerColumn(state, sibling, true);

    const offset = (target ?? 0) - markerColumn(state, item);

    if (target === undefined || offset <= 0) {
      return undefined;
    }

    const shifted = indentationChanges(state, item, offset);

    if (!shifted) {
      return undefined;
    }

    changes.push(...shifted);
    previous = item;
    previousTarget = target;
  }

  return { changes };
}

function relocateOutdentedItems(
  state: EditorState,
  selected: ListItem[],
  shift: ChangeSet,
  parent: ListItem,
) {
  const parentLast = itemLastLine(state, parent);
  const start = state.doc.lineAt(selected[0].marker.fromUtf16).from;
  const end = itemLastLine(state, selected[selected.length - 1]).to + 1;
  const eof = parentLast.number === state.doc.lines;
  const destination = parentLast.to + Number(!eof);
  const shifted = shift.apply(state.doc);
  const shiftedStart = shift.mapPos(start, -1);
  const moved = shifted.sliceString(shiftedStart, shift.mapPos(end, -1));
  const insert = eof ? "\n" + moved.slice(0, -1) : moved;

  const endings = state
    .field(endingState)
    .endings.slice(state.doc.lineAt(start).number - 1, state.doc.lineAt(end).number - 1);

  if (eof) {
    const lastEnding = endings.pop();

    if (lastEnding) {
      endings.unshift(lastEnding);
    }
  }

  const changes = state.changes([
    { from: start, to: end },
    { from: destination, insert },
  ]);

  function mapPosition(position: number, includeEnd = false) {
    const relative = Math.min(shift.mapPos(position, 1) - shiftedStart, moved.length - Number(eof));

    return start <= position && (position < end || (includeEnd && position === end))
      ? changes.mapPos(destination, -1) + Number(eof) + relative
      : changes.mapPos(position, 1);
  }

  const { anchor, head } = state.selection.main;

  return {
    changes,
    endings,
    selection: { anchor: mapPosition(anchor, true), head: mapPosition(head, true) },
    mapPosition,
  };
}

type FindParent = (item: ListItem) => ListItem | undefined;

function shiftOutdentedItems(state: EditorState, selected: ListItem[], parentOf: FindParent) {
  const edits: ChangeSpec[] = [];

  for (const item of selected) {
    const parent = parentOf(item);
    const offset = (parent ? markerColumn(state, parent) : 0) - markerColumn(state, item);
    const shifted = offset < 0 && indentationChanges(state, item, offset);

    if (!shifted) {
      return undefined;
    }

    edits.push(...shifted);
  }

  return state.changes(edits);
}

function outdentNeedsRelocation(state: EditorState, selected: ListItem[], parentOf: FindParent) {
  const lastSelected = new Map(
    selected.map((item) => [item.parentFrom, itemLastLine(state, item).number]),
  );

  return selected.some((item) => {
    const parent = parentOf(item);

    return parent && itemLastLine(state, parent).number > (lastSelected.get(item.parentFrom) ?? 0);
  });
}

function isContiguousSiblingGroup(
  state: EditorState,
  selected: ListItem[],
  parentOf: FindParent,
  parent: ListItem,
) {
  return selected.every((item, index) => {
    if (parentOf(item) !== parent) {
      return false;
    }

    const previous = selected[index - 1];

    return !previous || !state.sliceDoc(previous.range.toUtf16, item.range.fromUtf16).trim();
  });
}

function preservesListParents(
  items: ListItem[],
  projected: ListItem[],
  parentOf: FindParent,
  mapPosition: (position: number) => number,
) {
  const byMarker = new Map(projected.map((item) => [item.marker.fromUtf16, item]));

  const parentMarkers = new Map(
    projected.map((item) => [item.range.fromUtf16, item.marker.fromUtf16]),
  );

  return items.every((item) => {
    const next = byMarker.get(mapPosition(item.marker.fromUtf16));

    if (!next) {
      return false;
    }

    const expectedParent = parentOf(item);
    const expectedMarker = expectedParent && mapPosition(expectedParent.marker.fromUtf16);
    const actualMarker = next.parentFrom === null ? undefined : parentMarkers.get(next.parentFrom);

    return expectedMarker === actualMarker;
  });
}

function outdentPlacement(
  state: EditorState,
  selected: ListItem[],
  parentOf: FindParent,
  shift: ChangeSet,
) {
  if (!outdentNeedsRelocation(state, selected, parentOf)) {
    return { changes: shift, mapPosition: (position: number) => shift.mapPos(position, 1) };
  }

  // Moving an item past its parent keeps later siblings attached to that parent.
  // Leave mixed selections alone when they cannot move as one contiguous group.
  const parent = parentOf(selected[0]);

  if (!parent || !isContiguousSiblingGroup(state, selected, parentOf, parent)) {
    return undefined;
  }

  return relocateOutdentedItems(state, selected, shift, parent);
}

function projectedOutdentParents(selected: ListItem[], parentOf: FindParent): FindParent {
  const moved = new Set(selected.map((item) => item.range.fromUtf16));

  return (item) => {
    const parent = parentOf(item);

    return moved.has(item.range.fromUtf16) && parent ? parentOf(parent) : parent;
  };
}

function outdentItems(
  state: EditorState,
  items: ListItem[],
  selected: ListItem[],
): ListChange | undefined {
  if (!selected.length) {
    return undefined;
  }

  const byStart = new Map(items.map((item) => [item.range.fromUtf16, item]));

  const parentOf: FindParent = (item) =>
    item.parentFrom === null ? undefined : byStart.get(item.parentFrom);

  const shift = shiftOutdentedItems(state, selected, parentOf);

  if (!shift) {
    return undefined;
  }

  const placement = outdentPlacement(state, selected, parentOf, shift);

  if (!placement) {
    return undefined;
  }

  const { changes, mapPosition } = placement;

  const projected = projectEditorChanges(state, changes).blocks.filter(
    (block) => block.kind === "list-item",
  );

  const expectedParent = projectedOutdentParents(selected, parentOf);

  return preservesListParents(items, projected, expectedParent, mapPosition)
    ? placement
    : undefined;
}

export function planListChanges(
  state: EditorState,
  action: ListAction,
  first: Line,
  last: Line,
): ListChange | undefined {
  const items = listItems(state);

  if (action === "continue-list") {
    return continueList(state, items);
  }

  const selected = selectedItems(state, items, first, last);

  return action === "outdent-list"
    ? outdentItems(state, items, selected)
    : indentItems(state, items, selected);
}
