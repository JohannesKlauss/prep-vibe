import { history, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { expect, test } from "vite-plus/test";
import { editorLineEndings, endingState, restoreEndings } from "./editor-line-endings";

test("undo restores the original CRLF after an unrelated committed line removal", () => {
  let state = EditorState.create({
    doc: "Start\nNext\n[x](\nTarget.md)\nEnd",
    extensions: [history(), editorLineEndings(["crlf", "lf", "cr", "lf"])],
  });

  state = state.update({ changes: { from: 5, to: 6 } }).state;
  state = state.update({
    changes: [
      { from: 10, to: 11 },
      { from: 12, to: 25 },
    ],
    effects: restoreEndings.of(["lf", "lf"]),
    annotations: Transaction.addToHistory.of(false),
  }).state;

  expect(
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    }),
  ).toBe(true);
  expect(state.sliceDoc()).toBe("Start\nNext\nx\nEnd");
  expect(state.field(endingState).endings).toEqual(["crlf", "lf", "lf"]);
});
