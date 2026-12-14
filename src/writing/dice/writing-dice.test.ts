import { expect, it, vi } from "vitest";
import { rollDiceCommand } from "./roll-dice-command";
import { writingDice } from "./writing-dice.svelte";

it("announces only the current roll and retains its result after the overlay closes", () => {
  const sample = vi.fn(() => 0.995);
  const dice = writingDice(sample);
  const invocation = rollDiceCommand(dice.start).prepareBare?.("d100");

  if (!invocation) throw new Error("Expected an available d100 command.");

  invocation.run();
  const first = dice.active;

  if (!first) throw new Error("Expected a visible roll.");
  dice.reveal(first);
  expect(dice.announcement).toBe("Rolled d100. Result 100.");

  invocation.run();
  const second = dice.active;

  if (!second) throw new Error("Expected a replacement roll.");
  expect(second).not.toBe(first);
  expect(dice.announcement).toBe("");
  expect(sample).toHaveBeenCalledTimes(2);

  dice.reveal(first);
  dice.finish(first);
  expect(dice.active).toBe(second);
  expect(dice.announcement).toBe("");

  dice.reveal(second);
  dice.finish(second);
  expect(dice.active).toBeUndefined();
  expect(dice.announcement).toBe("Rolled d100. Result 100.");

  dice.reset();
  dice.reveal(second);
  expect(dice.announcement).toBe("");
});
