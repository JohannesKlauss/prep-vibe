import {
  countColumn,
  type ChangeSet,
  type ChangeSpec,
  type EditorState,
  type Line,
} from "@codemirror/state";
import { projectEditorChanges, readPfmProjection } from "./editor-projection";
import type { ListItem } from "./pfm";
import type { LineEnding } from "./campaign-workspace";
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

  if (
    previous &&
    !state.sliceDoc(Math.min(previous.range.toUtf16, line.from), line.from).trim() &&
    (column === markerColumn(state, previous) || column === markerColumn(state, previous, true))
  ) {
    return marker;
  }

  return null;
}

function continueList(state: EditorState, items: ListItem[]) {
  const { from, to } = state.selection.main;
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

  const start = state.doc.lineAt(item.marker.fromUtf16);
  const task = /^\[[ xX]\][ \t]+/.exec(state.sliceDoc(item.marker.toUtf16, start.to));

  if (from < item.marker.toUtf16 + (task?.[0].length ?? 0)) {
    return undefined;
  }

  const indent = state.sliceDoc(start.from, item.marker.fromUtf16);
  const marker = state.sliceDoc(item.marker.fromUtf16, item.marker.toUtf16);
  const ordered = /^(\d+)([.)][ \t]+)$/.exec(marker);
  const next = ordered ? Number(ordered[1]) + 1 + ordered[2] : marker;
  const prefix = "\n" + indent + next + (task ? "[ ] " : "");
  const inline = readPfmProjection(state).inline;
  let startAt = from;
  let endAt = to;

  if (from === to) {
    for (const span of inline) {
      if (span.content.fromUtf16 === startAt) {
        startAt = span.range.fromUtf16;
      } else if (span.content.toUtf16 === startAt) {
        startAt = span.range.toUtf16;
      }
    }

    endAt = startAt;
  }

  const crossing = inline.filter(
    ({ content }) => content.fromUtf16 < startAt && endAt < content.toUtf16,
  );

  const left = crossing.length
    ? (/[ \t]*$/.exec(state.sliceDoc(line.from, startAt))?.[0] ?? "")
    : "";

  const right = crossing.length ? (/^[ \t]*/.exec(state.sliceDoc(endAt, line.to))?.[0] ?? "") : "";

  const closer = crossing
    .toReversed()
    .map(({ range, content }) => state.sliceDoc(content.toUtf16, range.toUtf16))
    .join("");

  const opener = crossing
    .map(({ range, content }) => state.sliceDoc(range.fromUtf16, content.fromUtf16))
    .join("");

  const insert = closer + left + prefix + right + opener;
  const caret = startAt - left.length + insert.length;

  return {
    changes: { from: startAt - left.length, to: endAt + right.length, insert },
    selection: { anchor: caret, head: caret },
  };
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

function selectedItems(state: EditorState, items: ListItem[], first: Line, last: Line) {
  const selected = items.filter(
    ({ marker }) => first.from <= marker.fromUtf16 && marker.fromUtf16 <= last.to,
  );

  if (!selected.length) {
    const current = currentItem(items, state.selection.main.from);
    const empty = emptyListMarker(state, items, first);

    if (empty && first.number === last.number) {
      const fromUtf16 = first.from + empty[1].length;

      const previous =
        current ??
        items.findLast(
          (item) =>
            item.range.toUtf16 < first.from &&
            !state.sliceDoc(item.range.toUtf16, first.from).trim(),
        );

      const sibling =
        previous && markerColumn(state, previous) === countColumn(empty[1], state.tabSize);

      selected.push({
        kind: "list-item",
        range: { fromUtf16, toUtf16: first.to },
        marker: { fromUtf16, toUtf16: fromUtf16 + empty[2].length },
        ordered: /^\d/.test(empty[2]),
        listFrom: sibling ? previous.listFrom : first.from,
        parentFrom: previous ? (sibling ? previous.parentFrom : previous.range.fromUtf16) : null,
      });
    } else if (current) {
      selected.push(current);
    }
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

function outdentItems(state: EditorState, items: ListItem[], selected: ListItem[]) {
  if (!selected.length) {
    return undefined;
  }

  const byStart = new Map(items.map((item) => [item.range.fromUtf16, item]));

  const parentOf = (item: ListItem) =>
    item.parentFrom === null ? undefined : byStart.get(item.parentFrom);

  const moves = new Map<number, number | null>();
  const edits: ChangeSpec[] = [];

  for (const item of selected) {
    const parent = parentOf(item);
    const offset = (parent ? markerColumn(state, parent) : 0) - markerColumn(state, item);
    const shifted = offset < 0 && indentationChanges(state, item, offset);

    if (!shifted) {
      return undefined;
    }

    edits.push(...shifted);
    moves.set(item.range.fromUtf16, parent?.parentFrom ?? null);
  }

  const shift = state.changes(edits);
  const parent = parentOf(selected[0]);

  const lastSelected = new Map(
    selected.map((item) => [item.parentFrom, itemLastLine(state, item).number]),
  );

  const needsRelocation = selected.some((item) => {
    const ancestor = parentOf(item);

    return (
      ancestor && itemLastLine(state, ancestor).number > (lastSelected.get(item.parentFrom) ?? 0)
    );
  });

  // Moving an item past its parent keeps later siblings attached to that parent.
  // Leave mixed selections alone when they cannot move as one contiguous group.
  if (
    needsRelocation &&
    (!parent ||
      selected.some(
        (item, index) =>
          parentOf(item) !== parent ||
          (index > 0 &&
            state.sliceDoc(selected[index - 1].range.toUtf16, item.range.fromUtf16).trim()),
      ))
  ) {
    return undefined;
  }

  const relocated =
    needsRelocation && parent ? relocateOutdentedItems(state, selected, shift, parent) : undefined;

  const changes = relocated?.changes ?? shift;
  const mapPosition = relocated?.mapPosition ?? ((position: number) => changes.mapPos(position, 1));

  const projected = projectEditorChanges(state, changes).blocks.filter(
    (block) => block.kind === "list-item",
  );

  const byMarker = new Map(projected.map((item) => [item.marker.fromUtf16, item]));

  const parentMarkers = new Map(
    projected.map((item) => [item.range.fromUtf16, item.marker.fromUtf16]),
  );

  for (const item of items) {
    const next = byMarker.get(mapPosition(item.marker.fromUtf16));

    const expectedParent = moves.has(item.range.fromUtf16)
      ? moves.get(item.range.fromUtf16)
      : item.parentFrom;

    const originalParent = expectedParent == null ? undefined : byStart.get(expectedParent);

    const expectedMarker = originalParent && mapPosition(originalParent.marker.fromUtf16);
    const actualMarker = next?.parentFrom == null ? undefined : parentMarkers.get(next.parentFrom);

    if (!next || expectedMarker !== actualMarker) {
      return undefined;
    }
  }

  return relocated ?? { changes };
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
