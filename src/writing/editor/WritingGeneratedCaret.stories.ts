import type { Meta, StoryObj } from "@storybook/svelte-vite";
import fc from "fast-check";
import { expect, waitFor } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

const generatedCases = fc
  .sample(
    fc.record({
      die: fc.constantFrom(4, 8, 12, 20),
      columns: fc.constantFrom(1, 2, 4),
      before: fc.integer({ min: 0, max: 3 }),
      after: fc.integer({ min: 0, max: 3 }),
      width: fc.integer({ min: 560, max: 1420 }),
      click: fc.nat(40),
      leadingBlank: fc.boolean(),
      trailingBlank: fc.boolean(),
    }),
    { seed: 125, numRuns: 7 },
  )
  .map((scenario, index) => ({ ...scenario, title: `Relay log ${index + 1}` }));

const longProse =
  "The watch officer asks station control to confirm whether the maintenance crew is still aboard the relay platform before the last relief shuttle departs.";

function relayLog(scenario: (typeof generatedCases)[number]) {
  const before = Array.from(
    { length: scenario.before },
    (_, index) => `Entry ${index + 1} before the transmission.`,
  );

  const after = Array.from(
    { length: scenario.after },
    (_, index) => `Entry ${index + 1} after the transmission.`,
  );

  const outcomes = Array.from(
    { length: scenario.die },
    (_, index) => `${index + 1}. Signal ${index + 1}`,
  );

  return [
    pfmMarker,
    "",
    ...before,
    `Before the table. ${longProse}`,
    ...(scenario.leadingBlank ? [""] : []),
    ":::RandomTable[Relay signals]",
    "",
    `Layout: ${scenario.columns}`,
    "",
    ...outcomes,
    "",
    ":::",
    ...(scenario.trailingBlank ? [""] : []),
    `After the table. ${longProse}`,
    ...after,
  ].join("\n");
}

const meta = {
  title: "Campaign/Writing Generated Caret",
  component: WritingScreen,
  args: {
    workspace: glassStationWorkspaceFromNotes(
      new Map(generatedCases.map((scenario) => [`Notes/${scenario.title}.md`, relayLog(scenario)])),
    ),
  },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const GeneratedRandomTableNotes: Story = {
  play: async ({ canvas, userEvent, step }) => {
    if (import.meta.env.MODE !== "test") return;

    const { clickVisualRow, editableRows, expectCaretOn, pressArrow, walkVisualRows } =
      await import("../../../test/writing-caret");

    for (const scenario of generatedCases) {
      await step(
        `${scenario.title}, d${scenario.die}, ${scenario.columns} columns, ${scenario.width}px`,
        async () => {
          await setViewport(scenario.width, 2000);

          if (scenario.width < 840) {
            const rail = await canvas.findByRole("button", { name: "Notes rail" });
            await waitFor(() => expect(rail).toHaveAttribute("aria-expanded", "false"));
            await userEvent.click(rail);
          }

          await userEvent.click(await canvas.findByRole("button", { name: scenario.title }));
          const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
          await expect(canvas.getByRole("button", { name: `Roll d${scenario.die}` })).toBeVisible();
          await expect(canvas.getByRole("slider", { name: "Table layout" })).toHaveAttribute(
            "aria-valuetext",
            `${scenario.columns} columns by ${scenario.die / scenario.columns} rows`,
          );
          await document.fonts.ready;
          await new Promise<void>((ready) =>
            requestAnimationFrame(() => requestAnimationFrame(() => ready())),
          );
          const rows = editableRows(editor);
          const before = rows.findLastIndex(({ text }) => text.startsWith("Before the table."));
          const after = rows.findIndex(({ text }) => text.startsWith("After the table."));
          const wrapped = rows.findIndex(({ wrapIndex }) => wrapIndex > 0);
          await expect([before, after, wrapped].every((index) => index >= 0)).toBe(true);
          const sample = scenario.click % rows.length;

          for (const index of new Set([sample, before, after])) {
            await clickVisualRow(rows[index]);
            await expectCaretOn(editor, rows[index], "Generated click");
          }

          await clickVisualRow(rows[wrapped]);
          await expectCaretOn(editor, rows[wrapped], "Click wrapped text");
          await pressArrow("Up");
          await expectCaretOn(editor, rows[wrapped - 1], "Generated Up");
          await pressArrow("Down");
          await expectCaretOn(editor, rows[wrapped], "Generated Down");

          await clickVisualRow(rows[sample]);
          await walkVisualRows(editor, rows, sample, "Down");
          await walkVisualRows(editor, rows, rows.length - 1, "Up");
        },
      );
    }
  },
};
