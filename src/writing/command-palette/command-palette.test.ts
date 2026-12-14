import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { resolveCommands, type PaletteCommand } from "./command-palette";

const newNote = {
  id: "new-note",
  label: "New Note",
  keywords: ["Create"],
  kind: "action",
  run: () => {},
} satisfies PaletteCommand;

const rollDice = {
  id: "roll-dice",
  label: "Roll Dice",
  kind: "arguments",
  verb: "roll",
  usage: "roll 2d20",
  prepare: (raw) => {
    if (!raw)
      return Result.fail({ kind: "missing-arguments", message: "Enter a dice expression." });

    if (raw.toLowerCase() !== "2d20") {
      return Result.fail({
        kind: "invalid-arguments",
        message: "Use a dice expression like 2d20.",
      });
    }

    return Result.succeed({ label: "Roll 2d20", run: () => {} });
  },
} satisfies PaletteCommand;

const whitespace = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\u00a0"), minLength: 1 });

const roll = fc
  .tuple(
    fc.constantFrom("r", "R"),
    fc.constantFrom("o", "O"),
    fc.constantFrom("ll", "lL", "Ll", "LL"),
  )
  .map((letters) => letters.join(""));

describe("resolveCommands", () => {
  it("should list commands in registry order on a blank query", () => {
    const rows = resolveCommands([newNote, rollDice], " \t ");

    expect(rows).toMatchObject([
      { id: "new-note", kind: "ready" },
      { id: "roll-dice", kind: "needs-input", usage: "roll 2d20" },
    ]);
  });

  it.each(["new", " new NOTE ", "Create"])("should find New Note for %j", (query) => {
    expect(resolveCommands([newNote, rollDice], query)).toEqual([
      { id: "new-note", label: "New Note", kind: "ready", run: newNote.run },
    ]);
  });

  it.each([
    ["rol", "missing-arguments"],
    ["roll", "missing-arguments"],
    ["roll apples", "invalid-arguments"],
    ["roll 2d20 extra", "invalid-arguments"],
  ])("should show Roll Dice and its usage for %j", (query, problemKind) => {
    expect(resolveCommands([newNote, rollDice], query)).toMatchObject([
      {
        id: "roll-dice",
        label: "Roll Dice",
        kind: "needs-input",
        usage: "roll 2d20",
        problem: { kind: problemKind },
      },
    ]);
  });

  it("selects a bare argument without running the invocation", () => {
    const run = vi.fn();

    const prepareBare = (input: string) =>
      input === "d100" ? { label: "Roll d100", run } : undefined;

    const command = { ...rollDice, prepareBare };

    expect(resolveCommands([newNote, command], " d100 ")).toEqual([
      { id: "roll-dice", kind: "ready", label: "Roll d100", run },
    ]);
    expect(resolveCommands([newNote, command], "d100+1")).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("should display the prepared invocation label", () => {
    expect(resolveCommands([newNote, rollDice], "RoLl  2D20")).toMatchObject([
      { id: "roll-dice", label: "Roll 2d20", kind: "ready" },
    ]);
  });

  it.each(["zzzz", "rol 2d20"])("should find no commands for %j", (query) => {
    expect(resolveCommands([newNote, rollDice], query)).toEqual([]);
  });

  it("should route an exact whole verb only to its own parser and preserve the argument tail", async () => {
    await fc.assert(
      fc.asyncProperty(
        roll,
        whitespace,
        fc.string(),
        whitespace,
        async (verb, separator, tail, edge) => {
          const run = vi.fn();
          const prepare = vi.fn(() => Result.succeed({ run }));
          const inspect = vi.fn(rollDice.prepare);

          const registry = [
            {
              ...rollDice,
              id: "inspect-dice",
              verb: "inspect",
              keywords: ["roll"],
              prepare: inspect,
            },
            { ...rollDice, prepare },
          ];

          const rows = resolveCommands(registry, `${edge}${verb}${separator}${tail}${edge}`);

          expect(rows).toEqual([{ id: "roll-dice", label: "Roll Dice", kind: "ready", run }]);
          expect(prepare).toHaveBeenCalledExactlyOnceWith(tail.trim());
          expect(inspect).not.toHaveBeenCalled();
          expect(run).not.toHaveBeenCalled();
        },
      ),
    );
  });

  it("should never prepare an invocation for a partial verb with a tail", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("r", "RO", "RoL"),
        whitespace,
        fc.string(),
        async (verb, gap, tail) => {
          const prepare = vi.fn(rollDice.prepare);

          const rows = resolveCommands([{ ...rollDice, prepare }], `${verb}${gap}2d20${tail}`);

          expect(rows).toEqual([]);
          expect(prepare).not.toHaveBeenCalled();
        },
      ),
    );
  });
});
