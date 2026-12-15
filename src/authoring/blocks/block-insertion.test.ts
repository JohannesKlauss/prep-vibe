import { projectPfm } from "../pfm/pfm";
import { EditorState } from "@codemirror/state";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  markdownDestination,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { planSlashInsertion, slashQueryAtCaret } from "./editor-slash";
import { pfmDocument, noteContext } from "../../writing/editor/editor-pfm-state";
import { slashActions } from "./slash-choices";
import { blockForChoice, placeBlock, type InsertChoice } from "./block-insertion";

const context = {
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
  path: v.parse(notePath, "Notes/Test.md"),
};

const starterText = {
  "wants-and-requests": "What do they want?",
  lore: "Write the story behind this.",
  clue: "What can the party discover?",
  loot: "1 item",
  "read-aloud": "Write what the party sees or hears.",
  "stat-sheet": "2",
  "random-table": "",
};

it.each(slashActions)("inserts $label with the correct editing selection", ({ id }) => {
  const choice: InsertChoice =
    id === "embed"
      ? {
          kind: "embed",
          reference: {
            destination: v.parse(markdownDestination, "Other.md"),
            target: { kind: "summary" },
          },
        }
      : { kind: "local", block: id };

  const text = fc.string({ unit: fc.constantFrom("Ω", "🧭", "a", "漢", "e\u0301"), minLength: 1 });
  fc.assert(
    fc.property(
      text,
      fc.constantFrom("inline", "blank", "first"),
      fc.constantFrom("", "\n", "\nNext"),
      (word, position, tail) => {
        const prefix =
          position === "inline" ? word + " " : position === "blank" ? word + "\n\n" : "";

        const doc = prefix + "/x" + tail;
        const lineFrom = doc.lastIndexOf("\n", prefix.length - 1) + 1;
        const to = prefix.length + 2;

        const placed = placeBlock(blockForChoice(choice), {
          from: lineFrom,
          to,
          queryStart: prefix.length,
          beforeQuery: prefix.slice(lineFrom),
          previousLine: position === "blank" ? "" : undefined,
          nextLine: tail ? tail.slice(1) : undefined,
        });

        const source =
          doc.slice(0, placed.edit.from) + placed.edit.insert + doc.slice(placed.edit.to);

        expect(source.startsWith(prefix)).toBe(true);
        expect(source.endsWith(tail)).toBe(true);
        const { projection } = projectPfm(source, context);
        expect(
          projection.passages.targets.some(({ range }) => range.fromUtf16 === placed.start),
        ).toBe(true);
        const { anchor, head } = placed.selection;

        if (id === "embed") {
          const embed = projection.directives.find(({ value }) => value.kind === "note-embed");
          expect.assert(embed);
          expect(anchor).toBe(head);
          expect(source.slice(embed.opening.toUtf16, head)).toBe("\n");
        } else {
          expect(source.slice(anchor, head)).toBe(starterText[id]);
        }
      },
    ),
    { numRuns: 30 },
  );
});

it("rejects a slash query captured before the user typed another character", () => {
  const state = EditorState.create({
    doc: "/x",
    selection: { anchor: 2 },
    extensions: [noteContext.of(context), pfmDocument],
  });

  const query = slashQueryAtCaret(state);
  expect.assert(query);

  const updated = state.update({
    changes: { from: 2, insert: "y" },
    selection: { anchor: 3 },
  }).state;

  expect(planSlashInsertion(updated, query, { kind: "local", block: "clue" })).toBeFailure(
    (error) => expect(error).toBe("stale-query"),
  );
});
