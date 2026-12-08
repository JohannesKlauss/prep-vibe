import { history, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { expect, test } from "vite-plus/test";
import { committedEndings, editorLineEndings, endingState } from "./editor-line-endings";

test("undo restores the written line ending after an unrelated committed rewrite", () => {
  const original = "Before\nAfter\n\n[Link](Target.md)\n";

  const first = EditorState.create({
    doc: original,
    extensions: [history(), editorLineEndings(["crlf", "lf", "lf", "lf"])],
  });

  const joined = first.update({ changes: { from: 6, to: 7 }, userEvent: "delete.forward" }).state;
  const from = joined.sliceDoc().indexOf("[Link]");

  const committed = joined.update({
    changes: { from, to: joined.doc.length - 1, insert: "Link" },
    annotations: [Transaction.addToHistory.of(false), committedEndings.of(["lf", "lf", "lf"])],
  }).state;

  let current = committed;
  undo({ state: current, dispatch: (tr) => (current = tr.state) });

  expect(current.sliceDoc()).toBe("Before\nAfter\n\nLink\n");
  expect(current.field(endingState).endings).toEqual(["crlf", "lf", "lf", "lf"]);
});
