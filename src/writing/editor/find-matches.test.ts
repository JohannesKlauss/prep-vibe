import fc from "fast-check";
import { expect, it } from "vitest";
import { literalQuery, moveMatch } from "./find-matches";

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
