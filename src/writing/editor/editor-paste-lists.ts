import { countColumn, type EditorState } from "@codemirror/state";
import { replaceRanges } from "../../authoring/pfm/pfm-tree";
import { projectEditorChanges } from "./editor-pfm-state";

function couldNestFollowingItem(gap: string, markerWidth: number) {
  const indent = /^[ \t\n]*\n([ \t]+)$/.exec(gap)?.[1] ?? "";

  return countColumn(indent, 4) > markerWidth;
}

export function alignPastedLists(state: EditorState, insert: string) {
  if (!/^ {1,3}(?=[-+*\d])/m.test(insert)) {
    return insert;
  }

  const { from, to } = state.selection.main;
  const { blocks } = projectEditorChanges(state, state.changes({ from, to, insert }));
  const items = blocks.filter((block) => block.kind === "list-item");
  const firstFullLine = state.doc.lineAt(from).from === from ? 0 : insert.search(/\n|$/) + 1;

  const replacements = items.flatMap((item) => {
    if (item.parentFrom !== null) {
      return [];
    }

    const marker = item.marker.fromUtf16 - from;
    const end = item.range.toUtf16 - from;

    if (marker <= 0 || end > insert.length) {
      return [];
    }

    const start = insert.lastIndexOf("\n", marker - 1) + 1;
    const indent = insert.slice(start, marker);

    if (start < firstFullLine || !/^ {1,3}$/.test(indent)) {
      return [];
    }

    const indentation = new RegExp(`^${indent}(?=[ \t]*\\S)`, "gm");
    const markerWidth = insert.slice(marker, item.marker.toUtf16 - from).trimEnd().length;

    return [
      {
        span: { fromUtf16: start, toUtf16: end },
        replace: (item: string) => item.replace(indentation, ""),
        markerWidth,
      },
    ];
  });

  const last = replacements.at(-1);
  const pasteEnd = from + insert.length;
  const following = items.find((item) => item.marker.fromUtf16 >= pasteEnd);

  if (last && following) {
    const gap =
      insert.slice(last.span.toUtf16) +
      state.sliceDoc(to, following.marker.fromUtf16 - pasteEnd + to);

    if (couldNestFollowingItem(gap, last.markerWidth)) {
      return insert;
    }
  }

  return replaceRanges(insert, replacements) ?? insert;
}
