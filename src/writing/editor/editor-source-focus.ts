import { EditorView } from "@codemirror/view";
import type { BlockTarget } from "../../authoring/pfm/pfm";
import { range } from "../../authoring/pfm/pfm-tree";
import { sourceFocusPosition } from "../navigation/source-focus";
import { readPfmDocument } from "./editor-pfm-state";

export function focusSourceTarget(editor: EditorView, target: BlockTarget): boolean {
  const source = readPfmDocument(editor.state);
  const position = sourceFocusPosition(source, target);

  if (position === undefined) return false;

  if (source.protection.blocksEdit(range(position, position), true)) return false;

  editor.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: "center" }),
  });
  editor.focus();

  return editor.hasFocus;
}
