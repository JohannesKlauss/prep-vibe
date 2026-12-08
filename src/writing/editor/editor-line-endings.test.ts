import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { expect, test } from "vite-plus/test";
import { editorLineEndings, endingState, restoreEndings } from "./editor-line-endings";

function useHistory(state: EditorState, command: typeof undo) {
  let next = state;

  expect(
    command({
      state,
      dispatch: (transaction) => {
        next = transaction.state;
      },
    }),
  ).toBe(true);

  return next;
}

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

  state = useHistory(state, undo);
  expect(state.sliceDoc()).toBe("Start\nNext\nx\nEnd");
  expect(state.field(endingState).endings).toEqual(["crlf", "lf", "lf"]);
});

test("undo restores both historical line endings when backlink cleanup coalesces insertions", () => {
  let state = EditorState.create({
    doc: "[x]\n(Target.md)\n trailing",
    extensions: [history(), editorLineEndings(["crlf", "cr"])],
  });

  state = state.update({
    changes: [
      { from: 3, to: 4 },
      { from: 15, to: 16 },
    ],
  }).state;
  expect(state.sliceDoc()).toBe("[x](Target.md) trailing");

  state = state.update({
    changes: [
      { from: 0, to: 1 },
      { from: 2, to: 14 },
    ],
    effects: restoreEndings.of([]),
    annotations: Transaction.addToHistory.of(false),
  }).state;
  expect(state.sliceDoc()).toBe("x trailing");

  state = useHistory(state, undo);
  expect(state.sliceDoc()).toBe("x\n\n trailing");
  expect(state.field(endingState).endings).toEqual(["crlf", "cr"]);

  state = useHistory(state, redo);
  expect(state.sliceDoc()).toBe("x trailing");
  expect(useHistory(state, undo).field(endingState).endings).toEqual(["crlf", "cr"]);
});
