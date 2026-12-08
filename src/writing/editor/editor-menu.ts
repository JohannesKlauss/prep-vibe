import * as v from "valibot";
import menu from "./editor-menu.json";

const menuFormatting = v.picklist(["heading", "paragraph", "bold", "italic", "inline-code"]);

export const editorMenuAction = v.variant("kind", [
  v.object({ kind: v.literal("format"), action: menuFormatting }),
  v.object({ kind: v.literal("paste-plain"), text: v.string() }),
  v.object({ kind: v.literal("make-passage-linkable") }),
]);

export type EditorMenuAction = v.InferOutput<typeof editorMenuAction>;

export type MenuFormatting = v.InferOutput<typeof menuFormatting>;

export const formatShortcuts = v.parse(
  v.array(v.object({ action: menuFormatting, shortcut: v.string() })),
  menu,
);
