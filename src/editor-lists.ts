import { countColumn, type ChangeSpec, type EditorState, type Line } from "@codemirror/state";
import { readPfmProjection } from "./editor-projection";
import type { ListItem } from "./pfm";

type ListChange = { changes: ChangeSpec; selection?: { anchor: number; head: number } };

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
  const insert = "\n" + indent + next + (task ? "[ ] " : "");

  return {
    changes: { from, to, insert },
    selection: { anchor: from + insert.length, head: from + insert.length },
  };
}

function indentItems(
  state: EditorState,
  items: ListItem[],
  first: Line,
  last: Line,
  outdent: boolean,
) {
  const selected = items.filter(
    ({ marker }) => first.from <= marker.fromUtf16 && marker.fromUtf16 <= last.to,
  );

  if (!selected.length) {
    const current = currentItem(items, state.selection.main.from);
    const empty = emptyListMarker(state, items, first);

    if (empty && first.number === last.number) {
      const fromUtf16 = first.from + empty[1].length;
      selected.push({
        kind: "list-item",
        range: { fromUtf16, toUtf16: first.to },
        marker: { fromUtf16, toUtf16: fromUtf16 + empty[2].length },
        ordered: /^\d/.test(empty[2]),
      });
    } else if (current) {
      selected.push(current);
    }
  }

  const roots = selected.filter(
    (item, index) =>
      !selected.slice(0, index).some((other) => other.range.toUtf16 >= item.range.toUtf16),
  );

  const changes = [];
  let previous: ListItem | undefined;
  let previousOffset: number | undefined;

  for (const item of roots) {
    const column = markerColumn(state, item);

    const parent = items.findLast(
      (other) =>
        other.range.fromUtf16 < item.range.fromUtf16 &&
        other.range.toUtf16 >= item.range.toUtf16 &&
        markerColumn(state, other) < column,
    );

    const sibling = items.findLast(
      (other) =>
        other.range.fromUtf16 < item.range.fromUtf16 &&
        (parent === undefined || other.range.fromUtf16 > parent.range.fromUtf16) &&
        markerColumn(state, other) === column &&
        (other.range.toUtf16 < item.range.fromUtf16
          ? !state.sliceDoc(other.range.toUtf16, item.range.fromUtf16).trim()
          : other.range.toUtf16 === first.to && emptyMarker.test(first.text)),
    );

    const offset = outdent
      ? (parent ? markerColumn(state, parent) : 0) - column
      : sibling === previous
        ? previousOffset
        : sibling && markerColumn(state, sibling, true) - column;

    if (!offset) {
      return undefined;
    }

    const start = state.doc.lineAt(item.marker.fromUtf16).number;
    const end = state.doc.lineAt(item.range.toUtf16).number;

    for (let number = start; number <= end; number += 1) {
      const line = state.doc.line(number);
      const indent = /^[ \t]*/.exec(line.text)?.[0] ?? "";

      if (line.text.trim()) {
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

    previous = item;
    previousOffset = offset;
  }

  return changes.length ? { changes } : undefined;
}

export function planListChanges(
  state: EditorState,
  action: ListAction,
  first: Line,
  last: Line,
): ListChange | undefined {
  const items = listItems(state);

  return action === "continue-list"
    ? continueList(state, items)
    : indentItems(state, items, first, last, action === "outdent-list");
}
