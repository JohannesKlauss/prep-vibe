import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DiceRequest, formatDiceRequest, resolveDiceRoll } from "./dice-roll";

const pools = fc
  .constantFrom(2, 4, 6, 8, 10, 12, 20, 100)
  .chain((sides) =>
    fc
      .array(fc.integer({ min: 1, max: sides }), { minLength: 1, maxLength: 20 })
      .map((values) => ({ sides, values })),
  );

describe("dice requests", () => {
  it.each(["2d20+2", "3d2+4d8", "/2d20", "0d20", "01d20", "2 d20", "2d"])(
    "rejects %s",
    (notation) => expect(DiceRequest.parse(notation)).toBeFailure(),
  );

  it("rejects unsupported dice and oversized pools", () => {
    expect(DiceRequest.parse("d66")).toBeFailure((error) =>
      expect(error).toBe("unsupported-sides"),
    );
    expect(DiceRequest.parse("21d20")).toBeFailure((error) => expect(error).toBe("too-many-dice"));
  });

  it("normalizes explicit and implicit count one to the same notation", () => {
    for (const notation of [" d100 ", "1D100"]) {
      expect(DiceRequest.parse(notation)).toBeSuccess((request) =>
        expect(formatDiceRequest(request)).toBe("d100"),
      );
    }
  });
});

describe("dice rolls", () => {
  it("returns each sampled value in order and totals the group", () => {
    fc.assert(
      fc.property(pools, ({ sides, values }) => {
        expect(DiceRequest.parse(`  ${values.length}D${sides}  `)).toBeSuccess((request) => {
          const canonical = formatDiceRequest(request);
          const samples = values.map((value) => (value - 0.5) / sides);

          expect(DiceRequest.parse(canonical)).toBeSuccess((parsed) =>
            expect(parsed).toEqual(request),
          );
          expect(DiceRequest.parse(`${canonical}+2`)).toBeFailure();
          expect(resolveDiceRoll(request, samples)).toBeSuccess((roll) => {
            expect(roll.values).toEqual(values);
            expect(roll.total).toBe(values.reduce((sum, value) => sum + value, 0));
          });
        });
      }),
    );
  });

  it("requires one sample per logical die in the half-open unit interval", () => {
    expect(DiceRequest.parse("2d20")).toBeSuccess((request) => {
      expect(resolveDiceRoll(request, [0])).toBeFailure((error) =>
        expect(error).toBe("wrong-sample-count"),
      );

      for (const sample of [1, -0.1, NaN, Infinity]) {
        expect(resolveDiceRoll(request, [0, sample])).toBeFailure((error) =>
          expect(error).toBe("invalid-sample"),
        );
      }

      expect(resolveDiceRoll(request, [0, 1 - Number.EPSILON])).toBeSuccess((roll) =>
        expect(roll.values).toEqual([1, 20]),
      );
    });
  });
});
