import { defaultCreateDirectories } from "./campaign-workspace";
import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, workspaceHandle } from "./campaign-workspace";
import { planFormatting, planPaste } from "./editor-commands";
import { editorLineEndings, suppliedEndings } from "./editor-line-endings";
import { formattedNote } from "./editor-projection";
import { noteContext, readPfmDocument } from "./editor-pfm-state";
import { pfmMarker } from "./note-protection";

const context = {
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    createDirectories: defaultCreateDirectories,
  },
  path: v.parse(notePath, "Notes/Test.md"),
};

function editorState(doc: string, anchor: number, head = anchor) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [
      noteContext.of(context),
      formattedNote(undefined),
      editorLineEndings(Array.from(doc.matchAll(/\n/g), () => "lf")),
    ],
  });
}

function applyPlan(state: EditorState, result: ReturnType<typeof planFormatting>) {
  if (Result.isFailure(result) || Option.isNone(result.value)) {
    throw new Error("Expected an editor change");
  }

  const change = result.value.value;

  return state.update({
    changes: change.changes,
    selection: change.selection,
    annotations: change.endings && suppliedEndings.of(change.endings),
  }).state;
}

it("blocks a heading command that would put a prefix on a hidden comment line", () => {
  const doc = "First\n<!-- hidden -->\nLast";
  const result = planFormatting(editorState(doc, doc.length, 0), "heading");

  expect(result).toBeFailure((error) => {
    expect(error).toBe("protected-metadata");
  });
});

it("applies a level-two heading to an existing heading and retains the backward selection", () => {
  const doc = "# Relay";
  const state = editorState(doc, 7, 2);
  const next = applyPlan(state, planFormatting(state, "heading"));

  expect(next.sliceDoc()).toBe("## Relay");
  expect(next.selection.main).toMatchObject({ anchor: 8, head: 3 });
});

it("outdents an item after its parent's remaining children and retains the caret", () => {
  const doc = "- A\n  - B\n  - C\n- D";
  const state = editorState(doc, doc.indexOf("B") + 1);
  const next = applyPlan(state, planFormatting(state, "outdent-list"));

  expect(next.sliceDoc()).toBe("- A\n  - C\n- B\n- D");
  expect(next.selection.main.head).toBe(next.sliceDoc().indexOf("B") + 1);
});

it("continues a list without undoing emphasis on either side of the break", () => {
  const doc = "- *One Two*";
  const state = editorState(doc, doc.indexOf("One") + 3);
  const next = applyPlan(state, planFormatting(state, "continue-list"));

  expect(next.sliceDoc()).toBe("- *One*\n-  *Two*");
  expect(next.selection.main.head).toBe(next.sliceDoc().indexOf("Two"));
});

it("links a selection containing both literal brackets and existing marks", () => {
  const doc = "literal [brackets] *strong*";
  const state = editorState(doc, doc.length - 1, 0);

  const next = applyPlan(
    state,
    planPaste(state, { kind: "clipboard", plain: "https://example.test/" }),
  );

  expect(next.sliceDoc()).toBe("[literal \\[brackets\\] *strong*](<https://example.test/>)");
  expect(next.selection.main.head).toBe(next.doc.length);
});

it("retains existing escapes when constructing a link label", () => {
  const doc = "Literal \\[A\\]";
  const state = editorState(doc, 0, doc.length);

  const next = applyPlan(
    state,
    planPaste(state, { kind: "clipboard", plain: "https://example.test/" }),
  );

  expect(next.sliceDoc()).toBe("[Literal \\[A\\]](<https://example.test/>)");
});

it("keeps the reader and protection paired with the projected source revision", () => {
  const end = pfmMarker.length;
  const initial = editorState(pfmMarker, end);
  const markerOnly = readPfmDocument(initial);

  const blocked = initial.update({ changes: { from: end, insert: "# Scene" } });
  expect(blocked.docChanged).toBe(false);

  const next = initial.update({ changes: { from: end, insert: "\n# Scene" } }).state;
  expect(readPfmDocument(next).read()).toEqual({ kind: "pfm", safeSource: "# Scene" });
  expect(markerOnly.read()).toEqual({ kind: "pfm", safeSource: "" });
});
