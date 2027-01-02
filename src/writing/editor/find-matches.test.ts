import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { projectPfm } from "../../authoring/pfm/pfm";
import { range } from "../../authoring/pfm/pfm-tree";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { findMatches, literalQuery, moveMatch, selectedQuery } from "./find-matches";

const context = {
  path: v.parse(notePath, "Notes/Host.md"),
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
};

it("maps repeated visible phrases across inline formatting to their source endpoints", () => {
  const word = fc.string({ unit: fc.constantFrom("a", "Ω", "🧭"), minLength: 1 });

  fc.assert(
    fc.property(word, word, (first, last) => {
      const phrase = `${first} Station ${last}`;
      const formatted = `**${first}** [Station](Gate.md) *${last}*`;
      const source = `🌐 ${formatted} / ${phrase}`;
      const document = projectPfm(source, context);
      const selection = range(3, 3 + formatted.length);

      expect(selectedQuery(document, selection)).toBe(phrase);
      expect(findMatches(document, phrase)).toEqual([
        { kind: "source", ...range(selection.fromUtf16 + 2, selection.toUtf16 - 1) },
        { kind: "source", ...range(source.length - phrase.length, source.length) },
      ]);
      expect(findMatches(document, "Gate.md")).toEqual([]);
    }),
  );
});

it("excludes the task prefix and its gap from both matches and selection", () => {
  const source = "- [ ]   Signal";
  const document = projectPfm(source, context);

  expect(selectedQuery(document, range(0, source.length))).toBe("Signal");
  expect(findMatches(document, "-")).toEqual([]);
  expect(findMatches(document, "Signal")).toEqual([{ kind: "source", ...range(8, 14) }]);
});

it("skips embed syntax and keeps the text on either side distinct", () => {
  const source = 'Before\n\n<NoteEmbed destination="Gate.md" />\n\nAfter';
  const document = projectPfm(source, context);

  expect(findMatches(document, "NoteEmbed")).toEqual([]);
  expect(findMatches(document, "Gate.md")).toEqual([]);
  expect(findMatches(document, "BeforeAfter")).toEqual([]);
  expect(findMatches(document, "After")).toEqual([
    { kind: "source", ...range(source.length - 5, source.length) },
  ]);
});

it("finds literal fragments in order and wraps in either direction", () => {
  const fragment = fc.array(fc.constantFrom("a", "B", "(", "*", ".", "[", "\\", "🌙"), {
    minLength: 1,
  });

  fc.assert(
    fc.property(fragment, fc.integer({ min: 1, max: 20 }), (letters, count) => {
      const query = letters.join("");
      const text = `🌐 ${query.toUpperCase()} `.repeat(count);

      const matches = literalQuery(query)(text).map((match) => ({
        kind: "source" as const,
        ...match,
      }));

      expect(matches).toHaveLength(count);

      for (const [index, match] of matches.entries()) {
        expect(match.fromUtf16).toBe(index * (query.length + 4) + 3);
        expect(text.slice(match.fromUtf16, match.toUtf16)).toBe(query.toUpperCase());
        const next = moveMatch({ index, matches }, 1);
        expect(moveMatch({ index: next, matches }, -1)).toBe(index);
      }

      expect(moveMatch({ index: 0, matches }, -1)).toBe(count - 1);
      expect(moveMatch({ index: count - 1, matches }, 1)).toBe(0);
    }),
  );
});

it("clears matches for an empty query", () => {
  expect(literalQuery("")("Glass Station")).toEqual([]);
  expect(moveMatch({ index: 0, matches: [] }, 1)).toBe(0);
});
