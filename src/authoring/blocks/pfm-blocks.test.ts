import { defaultCreateDirectories } from "../../workspace/campaign-workspace";
import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, workspaceHandle } from "../../workspace/campaign-workspace";
import { passageAtSelection, planBlockAnchor } from "./editor-blocks";
import { editorLineEndings, endingState } from "../../writing/editor/editor-line-endings";
import { formattedNote } from "../../writing/editor/editor-projection";
import { noteContext, readPfmDocument } from "../../writing/editor/editor-pfm-state";
import { blockAnchor, projectPfm, resolveBlockAnchor, serializeBuiltInBlock } from "../pfm/pfm";
import { serializeBlockAnchor } from "./pfm-blocks";

const context = {
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
  path: v.parse(notePath, "Notes/Test.md"),
};

const anchor = v.parse(blockAnchor, "6a92bca9-6395-46e7-9e1d-33212c6ebc23");
const another = v.parse(blockAnchor, "6a92bca9-6395-46e7-9e1d-33212c6ebc24");
const marker = serializeBlockAnchor(anchor);

function project(source: string) {
  return projectPfm(source, context);
}

function resolved(source: string) {
  const match = resolveBlockAnchor(project(source).projection.passages, anchor);

  if (Result.isFailure(match) || Option.isNone(match.value)) {
    throw new Error("Missing passage");
  }

  return match.value.value;
}

function sourceAt(source: string, from: number, to: number) {
  return source.slice(from, to);
}

it("resolves moved and renamed passages at UTF-16 ranges, and refuses duplicate anchors", () => {
  const original = `# Title\n\n${marker}\n## 🛰️ Relay\n\nIntro.\n\n### Actions\n\nWait.\n\n## Next\n\nDone.`;
  const target = resolved(original);
  expect(target.kind).toBe("section");
  expect(sourceAt(original, target.focusFromUtf16, target.range.toUtf16)).toBe(
    "🛰️ Relay\n\nIntro.\n\n### Actions\n\nWait.",
  );

  const moved = `🐧 First paragraph.\n\n${marker}\n## New relay\n\nIntro.\n`;
  expect(resolved(moved).range.fromUtf16).toBe(moved.indexOf("## New relay"));
  expect(
    resolveBlockAnchor(project(`${moved}\n${marker}\nOther`).projection.passages, anchor),
  ).toBeFailure((error) => expect(error).toBe("ambiguous-anchor"));
});

it("preserves literal anchor lookalikes and leaves detached markers unresolved", () => {
  const variants = [
    `\`\`\`md\n${marker}\nParagraph\n\`\`\``,
    `    ${marker}\n    Paragraph`,
    `> ${marker}\n> Quoted paragraph`,
    `:::InfoBox[Missing closer]\n\n${marker}\nParagraph`,
    `${marker}\n:::ReadAloud[Missing closer]\n\nA paragraph`,
    `\\${marker}\nParagraph`,
    `${marker}\n\nParagraph`,
  ];

  for (const source of variants) {
    expect(resolveBlockAnchor(project(source).projection.passages, anchor)).toBeSuccess((match) =>
      expect(match).toBeNone(),
    );
  }

  for (const source of variants.slice(0, -1)) {
    const reading = project(source).read();
    const text = reading.kind === "pfm" ? reading.safeSource : reading.text;
    expect(text.replaceAll("&#45;", "-")).toContain("prep-vibe");
  }
});

it.each(["\n", "\n\n"])("rejects a duplicate marker without a target", (separator) => {
  const source = `${marker}${separator}${marker}\nKeep me.`;

  expect(resolveBlockAnchor(project(source).projection.passages, anchor)).toBeFailure((error) =>
    expect(error).toBe("ambiguous-anchor"),
  );
});

it("reports a duplicate even after its second passage becomes ineligible", () => {
  const ineligible = fc.constantFrom(
    "- Another clue.",
    "> Another clue.",
    "```text\nAnother clue.\n```",
  );

  fc.assert(
    fc.property(fc.uuid(), ineligible, (id, second) => {
      const shared = v.parse(blockAnchor, id);
      const comment = serializeBlockAnchor(shared);
      const beginning = `${comment}\nA clue.\n\n`;
      const document = project(`${beginning}${comment}\n${second}`);

      expect(resolveBlockAnchor(document.projection.passages, shared)).toBeFailure((error) =>
        expect(error).toBe("ambiguous-anchor"),
      );
      expect(
        document.protection.ranges.some(({ fromUtf16 }) => fromUtf16 === beginning.length),
      ).toBe(false);

      const reading = document.read();
      const text = reading.kind === "pfm" ? reading.safeSource : reading.text;

      expect(text.replaceAll("&#45;", "-")).toContain(`prep-vibe:block ${shared}`);
    }),
  );
});

it("does not count a literal lookalike as a duplicate", () => {
  const lookalike = fc.constantFrom(
    (comment: string) => ["```text", comment, "```"].join("\n"),
    (comment: string) => `> ${comment}\n> Quoted clue.`,
    (comment: string) => `:::InfoBox[Missing closer]\n\n${comment}\nAnother clue.`,
    (comment: string) => `\\${comment}\nAnother clue.`,
  );

  fc.assert(
    fc.property(fc.uuid(), lookalike, (id, renderLookalike) => {
      const shared = v.parse(blockAnchor, id);
      const comment = serializeBlockAnchor(shared);
      const document = project(`${comment}\nA clue.\n\n${renderLookalike(comment)}`);

      expect(resolveBlockAnchor(document.projection.passages, shared)).toBeSuccess((target) =>
        expect(target).toBeSome((block) =>
          expect(sourceAt(document.markdownLf, block.range.fromUtf16, block.range.toUtf16)).toBe(
            "A clue.",
          ),
        ),
      );
    }),
  );
});

it("selects paragraphs, sections and whole directives without crossing a target boundary", () => {
  const doc =
    "Opening\n\n## Section\n\nParagraph\n\n:::ReadAloud[Scene]\n\nRead this\n\n:::\n\n- List item";

  const state = EditorState.create({
    doc,
    extensions: [noteContext.of(context), formattedNote(undefined)],
  });

  function select(text: string, end?: string) {
    const anchor = doc.indexOf(text);

    return passageAtSelection(
      state.update({
        selection: { anchor, head: end ? doc.indexOf(end) + end.length : anchor },
      }).state,
    );
  }

  expect(select("Opening")?.kind).toBe("paragraph");
  expect(select("Section", "Read this")?.kind).toBe("section");
  expect(select("Section", "List item")?.kind).toBe("section");
  expect(select("Read this")?.kind).toBe("directive");
  expect(select("Read this", "List item")).toBeUndefined();
  expect(select("List item")).toBeUndefined();
});

function selectedTarget(state: EditorState) {
  const target = passageAtSelection(state);

  if (!target) {
    throw new Error("Missing selected passage");
  }

  return target;
}

function applyAnchorInsertion(state: EditorState, plan: ReturnType<typeof planBlockAnchor>) {
  if (Result.isFailure(plan) || Option.isNone(plan.value.change)) {
    throw new Error("Expected an anchor insertion");
  }

  return state.update(plan.value.change.value).state;
}

it("plans one source insertion, preserves mixed line endings, and reuses the saved ID", () => {
  const doc = "First 🛰️\n\n:::ReadAloud[Scene]\n\nSpeak.\n\n:::\n\nFinish.";

  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf("Speak.") },
    extensions: [
      noteContext.of(context),
      formattedNote(undefined),
      editorLineEndings(["crlf", "cr", "lf", "crlf", "cr", "lf", "crlf", "cr"]),
    ],
  });

  const target = selectedTarget(state);
  const next = applyAnchorInsertion(state, planBlockAnchor(state, target, anchor));

  expect(next.field(endingState).step?.changes).toEqual([
    {
      fromUtf16: doc.indexOf(":::"),
      toUtf16: doc.indexOf(":::"),
      insertLf: marker + "\n",
      lineEndings: ["cr"],
    },
  ]);
  expect(next.sliceDoc()).toBe(doc.replace(":::ReadAloud", marker + "\n:::ReadAloud"));
  expect(next.selection.main.head).toBe(next.sliceDoc().indexOf("Speak."));

  const inserted = selectedTarget(next);

  expect(planBlockAnchor(next, inserted, another)).toBeSuccess((value) =>
    expect(value).toEqual({ anchor, change: Option.none() }),
  );
  expect(planBlockAnchor(next, target, another)).toBeFailure((error) =>
    expect(error).toBe("stale-source"),
  );
});

it.each(["Keep me.", "## Keep me."])(
  "targets the passage immediately after a directive",
  (following) => {
    const doc = `:::ReadAloud[Scene]\nSpeak.\n:::\n${following}`;
    const from = doc.indexOf(following);

    const state = EditorState.create({
      doc,
      selection: { anchor: from },
      extensions: [noteContext.of(context), formattedNote(undefined)],
    });

    expect(passageAtSelection(state)?.range.fromUtf16).toBe(from);
    const selected = state.update({ selection: { anchor: from, head: doc.length } }).state;
    expect(passageAtSelection(selected)?.range.fromUtf16).toBe(from);
  },
);

it.each([
  { indent: "", replacement: "" },
  { indent: "  ", replacement: "" },
  { indent: "  ", replacement: " " },
])(
  "keeps a deleted target's marker from attaching to the next paragraph",
  ({ indent, replacement }) => {
    const doc = `${marker}\n${indent}Delete me.\n\nKeep me.`;

    const state = EditorState.create({
      doc,
      extensions: [noteContext.of(context), formattedNote(undefined)],
    });

    const next = state.update({
      changes: { from: doc.indexOf("Delete"), to: doc.indexOf("Keep"), insert: replacement },
    }).state;

    expect(next.sliceDoc()).toBe(`${marker}\n${indent}\n${replacement}Keep me.`);
    expect(resolveBlockAnchor(readPfmDocument(next).projection.passages, anchor)).toBeSuccess(
      (match) => expect(match).toBeNone(),
    );
  },
);

it("projects template fields and preserves the exact linked value span and following content", () => {
  const source =
    ":::InfoBox[Room]\n\n- *Deck:* 02\n- *Exit:* [Hall](<Hall.md>)\n\nKeep this.\n\n:::";

  const directive = project(source).projection.directives[0]?.value;

  if (directive?.kind !== "info-box" || directive.reference.kind !== "fields") {
    throw new Error("Missing Info Box");
  }

  const values = directive.reference.rows.map(({ value }) =>
    sourceAt(source, value.fromUtf16, value.toUtf16),
  );

  expect(values).toEqual(["02", "[Hall](<Hall.md>)"]);
  expect(directive.reference.remainder).toBeSome(({ fromUtf16, toUtf16 }) =>
    expect(sourceAt(source, fromUtf16, toUtf16)).toContain("Keep this."),
  );
  expect(
    project(source.replace("- *Deck:* 02", "- *Deck:*")).projection.directives[0]?.value,
  ).toMatchObject({ reference: { kind: "markdown" } });
});

it("creates an unchecked request in the Wants and Requests starter", () => {
  const source = serializeBuiltInBlock("wants-and-requests");

  const { blocks } = project(source).projection;

  const tasks = blocks.flatMap((block) =>
    block.kind === "list-item" && block.task ? [block.task] : [],
  );

  expect(
    tasks.map(({ checked, range }) => [checked, source.slice(range.fromUtf16, range.toUtf16)]),
  ).toEqual([
    [false, "[ ]"],
    [false, "[ ]"],
  ]);
});

it("opens the Stat Sheet starter with its first editable field populated", () => {
  const source = serializeBuiltInBlock("stat-sheet");

  const [directive] = project(source).projection.directives;
  const value = directive?.value;

  expect.assert(value?.kind === "stat-sheet" && value.reference.kind === "fields");
  const [first] = value.reference.rows;
  expect({
    label: source.slice(first.key.fromUtf16, first.key.toUtf16),
    value: source.slice(first.value.fromUtf16, first.value.toUtf16),
  }).toEqual({ label: "Hits", value: "2" });
});
