import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { projectPfm } from "../pfm/pfm";
import {
  dice,
  makeRandomTable,
  randomTableLayouts,
  selectRandomTableOutcome,
  setRandomTableLayout,
} from "./random-table";
import { randomTableSource, randomTableStarter } from "./random-table-markdown";

const context = {
  path: v.parse(notePath, "Notes/Tables.md"),
  campaign: {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  },
};

const tableText = fc
  .array(fc.constantFrom("signal", "[", "]", "\\", "<", "{", "`", "2. ", "雨", "🛰", "&"), {
    minLength: 1,
    maxLength: 6,
  })
  .map((parts) => parts.join(""));

const tables = fc.constantFrom(...dice).chain((die) => {
  const rolls =
    die === 66
      ? [1, 2, 3, 4, 5, 6].flatMap((tens) => [1, 2, 3, 4, 5, 6].map((ones) => tens * 10 + ones))
      : Array.from({ length: die }, (_, i) => i + 1);

  return fc.record({
    die: fc.constant(die),
    name: tableText,
    columns: fc.constantFrom(...[1, 2, 3, 4].filter((columns) => rolls.length % columns === 0)),
    entries: fc.array(tableText, { minLength: rolls.length, maxLength: rolls.length }),
    rolls: fc.constant(rolls),
  });
});

describe("random tables", () => {
  it("round-trips numbered entries and the chosen layout through PFM", () => {
    fc.assert(
      fc.property(tables, fc.integer({ min: 0, max: 30 }), ({ rolls, ...input }, position) => {
        expect(makeRandomTable(input)).toBeSuccess((table) => {
          const prefix = " 🛰 preceding prose\n\n".repeat(position);
          const source = `${prefix}${randomTableSource(table)}\n\nNext passage`;
          const { projection } = projectPfm(source, context);

          expect(projection.directives[0]).toMatchObject({
            range: { fromUtf16: prefix.length },
            value: { kind: "random-table", state: "complete", table },
          });
          expect(table.outcomes).toEqual(
            rolls.map((roll, index) => ({ roll, text: input.entries[index].trim() })),
          );
        });
      }),
    );
  });

  it("assigns each outcome the same sample interval and preserves its paired text", () => {
    fc.assert(
      fc.property(tables, fc.integer({ min: 1, max: 1023 }), ({ rolls, ...input }, numerator) => {
        expect(makeRandomTable(input)).toBeSuccess((table) => {
          const withinOutcome = numerator / 1024;

          for (const [index, roll] of rolls.entries()) {
            const sample = (index + withinOutcome) / rolls.length;

            expect(selectRandomTableOutcome(table, sample)).toBeSuccess((outcome) => {
              expect(outcome).toEqual({ roll, text: input.entries[index].trim() });
            });
          }
        });
      }),
    );
  });

  const valid = { name: "Signals", die: 4, columns: 2, entries: ["A", "B", "C", "D"] };

  it("makes the complete table name searchable at the table source range", () => {
    expect(makeRandomTable({ ...valid, name: "Relay disturbances" })).toBeSuccess((table) => {
      const prefix = "A quiet signal\n\n";
      const source = randomTableSource(table);
      const document = projectPfm(prefix + source, context);

      expect(document.readPassages()).toContainEqual({
        text: table.name,
        range: { fromUtf16: prefix.length, toUtf16: prefix.length + source.length },
      });
    });
  });

  it("uses the first and last outcomes at the limits of the sample range", () => {
    expect(makeRandomTable(valid)).toBeSuccess((table) => {
      expect(selectRandomTableOutcome(table, 0)).toBeSuccess((outcome) => {
        expect(outcome).toEqual({ roll: 1, text: "A" });
      });
      expect(selectRandomTableOutcome(table, 1 - Number.EPSILON / 2)).toBeSuccess((outcome) => {
        expect(outcome).toEqual({ roll: 4, text: "D" });
      });
    });
  });

  it.each([-0.01, 1, NaN, -Infinity, Infinity])("rejects sample %s", (sample) => {
    expect(makeRandomTable(valid)).toBeSuccess((table) => {
      expect(selectRandomTableOutcome(table, sample)).toBeFailure((error) => {
        expect(error).toBe("invalid-sample");
      });
    });
  });

  it.each([
    [{ die: 7 }, "invalid-die"],
    [{ name: "Signal\n" }, "invalid-name"],
    [{ name: " " }, "invalid-name"],
    [{ entries: ["A", "", "C", "D"] }, "invalid-outcomes"],
    [{ entries: ["A", "B", "C", "D\n"] }, "invalid-outcomes"],
    [{ entries: ["A", "B", "C"] }, "invalid-outcomes"],
    [{ columns: 3 }, "invalid-layout"],
  ])("rejects invalid table input %j", (change, expected) => {
    expect(makeRandomTable({ ...valid, ...change })).toBeFailure((error) => {
      expect(error).toBe(expected);
    });
  });

  it("limits layouts to evenly divided grids with up to four columns", () => {
    expect(randomTableLayouts(12)).toEqual([
      { columns: 1, rows: 12 },
      { columns: 2, rows: 6 },
      { columns: 3, rows: 4 },
      { columns: 4, rows: 3 },
    ]);
    expect(randomTableLayouts(66)).toEqual([
      { columns: 1, rows: 36 },
      { columns: 2, rows: 18 },
      { columns: 3, rows: 12 },
      { columns: 4, rows: 9 },
    ]);

    expect(makeRandomTable(valid)).toBeSuccess((table) => {
      expect(setRandomTableLayout(table, 4)).toBeSuccess((updated) => {
        expect(updated.outcomes).toEqual(table.outcomes);
        expect(updated.columns).toBe(4);
        expect(table.columns).toBe(2);
      });
      expect(setRandomTableLayout(table, 6)).toBeFailure((error) => {
        expect(error).toBe("invalid-layout");
      });
    });
  });

  it("classifies the slash starter", () => {
    const { projection } = projectPfm(randomTableStarter, context);

    expect(projection.directives[0]?.value).toMatchObject({
      kind: "random-table",
      state: "starter",
    });
  });

  const source = ":::RandomTable[Signals]\n\nLayout: 2\n\n1. A\n2. B\n3. C\n4. D\n\n:::";

  it("keeps a reference definition in an outcome as literal table text", () => {
    const text = "[signal]: <Relay.md>";
    const note = `${source.replace("1. A", `1. ${text}`)}\n\nUse the [signal].`;
    const { projection } = projectPfm(note, context);

    expect(projection.directives[0]?.value).toMatchObject({
      kind: "random-table",
      state: "complete",
      table: { outcomes: [{ roll: 1, text }, { roll: 2 }, { roll: 3 }, { roll: 4 }] },
    });
    expect(projection.inline).toEqual([]);
  });

  it.each([
    source.replace("Layout: 2", "Layout: 6"),
    source.replace("Layout: 2", "Layout: 3"),
    source.replace("2. B", "3. B"),
    source.replace("2. B", "2. "),
    source.replace("3. C\n", ""),
    source.slice(0, -3),
    randomTableStarter.replace("Random table", "Signals"),
  ])("keeps malformed table source editable", (malformed) => {
    const { projection } = projectPfm(malformed, context);

    expect(projection.directives).toEqual([]);
    expect(projection.literal).toContainEqual({ fromUtf16: 0, toUtf16: malformed.length });
  });
});
