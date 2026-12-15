import { defaultCreateDirectories } from "../../workspace/campaign-workspace";
import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, workspaceHandle, type LineEnding } from "../../workspace/campaign-workspace";
import { planFormatting, planPaste } from "./editor-commands";
import { editorLineEndings, endingState, suppliedEndings } from "./editor-line-endings";
import { formattedNote } from "./editor-projection";
import { noteContext, readPfmDocument } from "./editor-pfm-state";
import { pfmMarker } from "../../authoring/pfm/note-protection";

const context = {
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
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
  expect(readPfmDocument(next).read()).toMatchObject({
    kind: "pfm",
    safeSource: `${pfmMarker}\n# Scene`,
  });
  expect(markerOnly.read()).toMatchObject({ kind: "pfm", safeSource: pfmMarker });
});

it("keeps a double backtick inside pasted inline code", () => {
  const before = "Lead 🧭 ";
  const text = "a``z";
  const state = editorState(before + "end.", before.length);

  const next = applyPlan(
    state,
    planPaste(state, {
      kind: "clipboard",
      plain: text,
      rich: { kind: "inline", content: [{ kind: "code", text }] },
    }),
  );

  const [code] = readPfmDocument(next).projection.inline;
  expect(code?.kind).toBe("code");
  expect(next.sliceDoc(code.content.fromUtf16, code.content.toUtf16)).toBe(text);
});

it("removes the leading spaces from pasted root lists and shifts their nested items with them", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 3 }), fc.constantFrom("-", "1."), (width, marker) => {
      const padding = " ".repeat(width);
      const nested = " ".repeat(marker.length + 1);
      const state = editorState("Before\n\nAfter", 8);

      const next = applyPlan(
        state,
        planPaste(state, {
          kind: "clipboard",
          plain: `${padding}${marker} Parent\r\n${padding}${nested}- Child\r\n\r\n`,
        }),
      );

      expect(next.sliceDoc()).toBe(`Before\n\n${marker} Parent\n${nested}- Child\n\nAfter`);
      expect(next.field(endingState).endings).toEqual(["lf", "lf", "crlf", "crlf", "crlf"]);
    }),
  );
});

it.each([
  { before: "```txt\n", plain: " - code\n", after: "```" },
  { before: "- Parent\n", plain: "  - Child", after: "" },
  { before: "In prose", plain: " - aside", after: "" },
  { before: "", plain: "    - indented", after: "" },
  { before: "", plain: " - Pasted\n", after: "  - Existing sibling" },
  { before: "", plain: " - First\n  - Second\n", after: "  - Existing sibling" },
])("preserves indentation when pasting $plain after $before", ({ before, plain, after }) => {
  const state = editorState(before + after, before.length);
  const next = applyPlan(state, planPaste(state, { kind: "clipboard", plain }));

  expect(next.sliceDoc()).toBe(before + plain + after);
});

it("keeps list indentation for Paste as Plain Text", () => {
  const text = " - First\n - Second";
  const state = editorState("", 0);
  const next = applyPlan(state, planPaste(state, { kind: "plain", text }));

  expect(next.sliceDoc()).toBe(text);
});

it("keeps each pasted line ending and the surrounding source when replacing a backward selection", async () => {
  const ending = fc.constantFrom<{ bytes: string; kind: LineEnding }>(
    { bytes: "\n", kind: "lf" },
    { bytes: "\r\n", kind: "crlf" },
    { bytes: "\r", kind: "cr" },
  );

  const line = fc.string({ unit: fc.constantFrom("a", "🧭", "船", "e\u0301", " ") });

  await Promise.resolve(
    fc.assert(
      fc.property(fc.array(fc.tuple(line, ending), { minLength: 1 }), line, (lines, last) => {
        const before = "Opening\n🛰 ";
        const selection = "Replace\nthis";
        const after = " tail\nFinish";
        const doc = before + selection + after;

        const state = EditorState.create({
          doc,
          selection: { anchor: before.length + selection.length, head: before.length },
          extensions: [
            noteContext.of(context),
            formattedNote(undefined),
            editorLineEndings(["crlf", "lf", "cr"]),
          ],
        });

        const plain = lines.map(([text, ending]) => `a${text}${ending.bytes}`).join("") + last;
        const normalized = lines.map(([text]) => `a${text}\n`).join("") + last;

        const next = applyPlan(state, planPaste(state, { kind: "plain", text: plain }));

        expect({
          source: next.sliceDoc(),
          endings: next.field(endingState).endings,
          caret: next.selection.main.head,
        }).toEqual({
          source: before + normalized + after,
          endings: ["crlf", ...lines.map(([, ending]) => ending.kind), "cr"],
          caret: before.length + normalized.length,
        });
      }),
    ),
  );
});
