import fc from "fast-check";
import { expect, it } from "vitest";
import type { LineEnding } from "../workspace/campaign-workspace";
import {
  offsetsAfterReopen,
  persistedText,
  reopenedText,
  stageSourceChanges,
} from "./source-edits";

it("exports whole Unicode characters when a browser edit changes just the low surrogate", async () => {
  const character = fc
    .integer({ min: 0x1f400, max: 0x1f7ff })
    .map((point) => String.fromCodePoint(point));

  const prefix = fc.string({ unit: fc.constantFrom("a", "🧭", "e\u0301") });

  await Promise.resolve(
    fc.assert(
      fc.property(
        prefix,
        fc.uniqueArray(character, { minLength: 2, maxLength: 2 }),
        (before, pair) => {
          const [oldCharacter, newCharacter] = pair;
          const source = { markdownLf: `${before}${oldCharacter} after`, lineEndings: [] };

          const staged = stageSourceChanges(source, {
            from: before.length + 1,
            to: before.length + 2,
            insert: newCharacter.slice(1),
          });

          expect(staged.step?.changes).toEqual([
            {
              fromUtf16: before.length,
              toUtf16: before.length + oldCharacter.length,
              insertLf: newCharacter,
              lineEndings: [],
            },
          ]);
        },
      ),
    ),
  );
});

it.each(["before", "after"] as const)("inherits the closer %s line ending", async (near) => {
  const spacing = fc.string({ unit: fc.constant("a") });

  const neighborEndings = fc.constantFrom<[LineEnding, LineEnding]>(
    ["crlf", "cr"],
    ["cr", "lf"],
    ["lf", "crlf"],
  );

  await Promise.resolve(
    fc.assert(
      fc.property(spacing, neighborEndings, (padding, [first, last]) => {
        const left = near === "before" ? "🧭" : "🧭abc";
        const right = near === "after" ? "船" : "船abc";
        const before = "Prior\n" + padding + left;
        const after = right + padding + "\nNext";
        const source = { markdownLf: before + after, lineEndings: [first, last] };

        const staged = stageSourceChanges(source, { from: before.length, insert: "\n" });

        expect(staged.lineEndings).toEqual([first, near === "before" ? first : last, last]);
      }),
    ),
  );
});

it("uses LF when splitting a note with no line endings", () => {
  const source = { markdownLf: "Unbroken", lineEndings: [] };

  const staged = stageSourceChanges(source, { from: 2, insert: "\n" });

  expect(staged.lineEndings).toEqual(["lf"]);
});

it.each([
  { hasBom: false, marker: "" },
  { hasBom: true, marker: "\uFEFF" },
])("preserves source bytes and reopened offsets with hasBom=$hasBom", ({ hasBom, marker }) => {
  const source = { markdownLf: "x\uFEFFfirst\n\n🧭", lineEndings: ["cr", "lf"] as const, hasBom };
  const staged = stageSourceChanges(source, { from: 0, to: 1, insert: "" });
  const reopened = `${marker}first\n🧭`;

  expect(persistedText(staged)).toBe(`${marker}\uFEFFfirst\r\n🧭`);
  expect(reopenedText(staged)).toBe(reopened);
  expect(offsetsAfterReopen(staged)(staged.markdownLf.indexOf("🧭"))).toBe(reopened.indexOf("🧭"));
});
