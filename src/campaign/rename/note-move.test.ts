import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { test, expect } from "vitest";
import { notePath } from "../../workspace/campaign-workspace";
import { planNoteMove } from "./note-move";

const folder = fc.string({ unit: fc.constantFrom("a", "b", "é", "한"), minLength: 1 });
const title = fc.constantFrom(["Café", "CAFE\u0301"], ["Straße", "STRASSE"], ["Σ", "ς"]);

test("only same-folder siblings block names with equivalent Unicode and case", () => {
  fc.assert(
    fc.property(folder, title, (directory, [original, equivalent]) => {
      const from = v.parse(notePath, `${directory}/Draft.MD`);
      const to = v.parse(notePath, `${directory}/${equivalent}.MD`);
      const sibling = v.parse(notePath, `${directory}/${original}.md`);
      const elsewhere = v.parse(notePath, `${directory}/another/${original}.md`);

      expect(planNoteMove(from, equivalent, [from, sibling])).toEqual(
        Result.fail({ kind: "path-taken", path: to }),
      );
      expect(planNoteMove(from, equivalent, [from, elsewhere])).toEqual(
        Result.succeed({ kind: "move", move: { from, to } }),
      );
    }),
  );
});

test("allows a case-only rename and recognizes an exact filename", () => {
  const from = v.parse(notePath, "Draft.MD");
  const to = v.parse(notePath, "DRAFT.MD");

  expect(planNoteMove(from, "DRAFT", [from])).toEqual(
    Result.succeed({ kind: "move", move: { from, to } }),
  );
  expect(planNoteMove(from, "Draft", [from])).toEqual(Result.succeed({ kind: "unchanged" }));
});
