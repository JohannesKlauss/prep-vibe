import { expect, it } from "vitest";
import { diceFaces, dieFaceLabel, dieMeshIndex, dieMeshSize } from "./dice-faces";
import { DiceRequest, resolveDiceRoll } from "./dice-roll";

it("maps every percentile result to the corresponding two numbered mesh faces", () => {
  expect(DiceRequest.parse("d100")).toBeSuccess((request) => {
    for (let total = 1; total <= 100; total += 1) {
      expect(resolveDiceRoll(request, [(total - 0.5) / 100])).toBeSuccess((roll) => {
        const [tens, units] = String(total % 100).padStart(2, "0");
        const faces = diceFaces(roll);

        expect(roll.total).toBe(total);
        expect(faces.map(dieMeshSize)).toEqual([10, 10]);
        expect(faces.map(dieFaceLabel)).toEqual([`${tens}0`, units]);
        expect(faces.map(dieMeshIndex)).toEqual([
          (Number(tens) || 10) - 1,
          (Number(units) || 10) - 1,
        ]);
      });
    }
  });
});

it("labels face ten of an ordinary d10 with 10", () => {
  expect(DiceRequest.parse("d10")).toBeSuccess((request) => {
    expect(resolveDiceRoll(request, [0.99])).toBeSuccess((roll) =>
      expect(diceFaces(roll).map(dieFaceLabel)).toEqual(["10"]),
    );
  });
});
