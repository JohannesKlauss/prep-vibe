import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import fc from "fast-check";
import { expect, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { primaryModifier, readingShortcut, setViewport } from "../../../test/writing-screen";
import { dice, randomTableLayouts, rollValues } from "../../authoring/random-tables/random-table";
import WritingScreen from "../WritingScreen.svelte";

const relayLog = "A steady pulse.\n\n";

const meta = {
  title: "Campaign/Writing Random Tables",
  component: WritingScreen,
  args: {
    workspace: glassStationWorkspaceFromNotes(new Map([["Notes/Relay Log.md", relayLog]])),
  },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const InsertReadAndUndo: Story = {
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Relay Log" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(editor);

    if (!view) throw new Error("Missing note editor.");

    editor.focus();
    await userEvent.keyboard("{End}{Enter}{Enter}/random table");
    await expect(await canvas.findByRole("option", { name: /Random table/ })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    const name = await canvas.findByRole("textbox", { name: "Table name" });
    await userEvent.type(name, "Station signals");
    const die = canvas.getByRole("combobox", { name: "Die" });
    await userEvent.selectOptions(die, "66");
    const outcomes = canvas.getByRole("textbox", { name: "Outcomes" });
    const entries = Array.from({ length: 36 }, (_, index) => `Channel ${index + 1}`);
    await userEvent.type(outcomes, entries.join("\n"));
    const starter = view.state.sliceDoc();
    const blockSave = new Compartment();
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        blockSave.of(
          EditorState.transactionFilter.of((transaction) =>
            transaction.isUserEvent("input.random-table") ? [] : transaction,
          ),
        ),
      ),
    });
    const insert = canvas.getByRole("button", { name: "Insert table" });
    await userEvent.click(insert);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Your entries are still here.",
    );
    await expect(outcomes).toHaveValue(entries.join("\n"));
    await expect(name).toHaveValue("Station signals");
    await expect(view.state.sliceDoc()).toBe(starter);

    view.dispatch({ effects: blockSave.reconfigure([]) });
    await userEvent.click(insert);
    const table = await canvas.findByRole("region", { name: "Station signals" });
    const list = within(table).getAllByRole("listitem");
    await expect(list).toHaveLength(36);
    await expect(list[0]).toHaveTextContent("11. Channel 1");
    await expect(list.at(-1)).toHaveTextContent("66. Channel 36");
    const original = view.state.sliceDoc();
    const layout = within(table).getByRole("slider", { name: "Table layout" });
    layout.focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(layout).toHaveAttribute("aria-valuetext", "3 columns by 12 rows");
    await expect(view.state.sliceDoc()).toBe(original.replace("Layout: 2", "Layout: 3"));

    editor.focus();
    await userEvent.keyboard(readingShortcut());
    const reader = within(await canvas.findByRole("article", { name: "Note preview" }));
    const readerTable = within(await reader.findByRole("region", { name: "Station signals" }));
    await userEvent.click(readerTable.getByRole("button", { name: "Roll d66" }));
    await expect(readerTable.getByRole("status")).toHaveTextContent(/[1-6]{2}\. Channel \d+/);
    await userEvent.keyboard(readingShortcut());
    await expect(await canvas.findByRole("textbox", { name: "Campaign note" })).toHaveFocus();
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(view.state.sliceDoc()).toBe(original);
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(await canvas.findByRole("heading", { name: "New random table" })).toBeVisible();
    await expect(view.state.sliceDoc()).toBe(starter);
  },
};

const layouts = dice.flatMap((die) =>
  randomTableLayouts(die).map(({ columns }) => ({ die, columns })),
);

const outcomeText = fc
  .array(fc.constantFrom("relay", "watch", "signal", "überprüfen", "🛰️"), {
    minLength: 45,
    maxLength: 65,
  })
  .map((words) => words.join(" "));

function textRects(element: HTMLElement) {
  const text = [...element.childNodes].find((node) => node instanceof Text && node.data.trim());

  if (!text) throw new Error("Missing rendered text.");

  const range = document.createRange();
  range.selectNodeContents(text);

  return [...range.getClientRects()];
}

export const WrappedOutcomes: Story = {
  beforeEach: () => setViewport(1000),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Relay Log" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(editor);

    if (!view) throw new Error("Missing note editor.");

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...layouts),
        fc.integer({ min: 900, max: 1300 }),
        fc.nat(99),
        outcomeText,
        async ({ die, columns }, width, outcomeIndex, text) => {
          await setViewport(width);
          const rolls = rollValues(die);
          const wrappedRoll = rolls[outcomeIndex % rolls.length];
          const title = `Relay signals d${die}, ${columns} columns`;

          const outcomes = rolls.map(
            (roll) => `${roll}. ${roll === wrappedRoll ? text : "A clear tone"}`,
          );

          const source = [
            `:::RandomTable[${title}]`,
            "",
            `Layout: ${columns}`,
            "",
            ...outcomes,
            "",
            ":::",
            "",
          ].join("\n");

          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } });

          const table = within(await canvas.findByRole("region", { name: title }));
          const outcome = await table.findByText(text);
          await document.fonts.ready;
          const lines = textRects(outcome);
          await expect(lines.length).toBeGreaterThan(1);

          const left = lines[0].left;
          const marker = table.getByText(`${wrappedRoll}.`);

          await expect(
            Math.max(...lines.map((line) => Math.abs(line.left - left))),
            "Wrapped text starts under the first line",
          ).toBeLessThan(1);
          await expect(left).toBeGreaterThan(textRects(marker)[0].right);

          const items = table.getAllByRole("listitem");

          const positions = items.map((item, index) => {
            const { left, top } = item.getBoundingClientRect();
            const roll = rolls[index];
            const label = within(item).getByText(`${roll}.`);
            const labelOffset = Math.abs(textRects(label)[0].left - left);

            return { left, top, roll, labelOffset };
          });

          const heading = table.getByRole("heading", { name: title });

          await expect(
            Math.max(...positions.map(({ labelOffset }) => labelOffset)),
            "Roll label starts at the column edge",
          ).toBeLessThan(1);
          await expect(positions[0].left).toBeCloseTo(textRects(heading)[0].left, 0);
          await expect(new Set(positions.map(({ left }) => left)).size).toBe(columns);
          await expect(
            positions.sort((a, b) => a.left - b.left || a.top - b.top).map(({ roll }) => roll),
          ).toEqual(rolls);
        },
      ),
      { seed: 208, numRuns: 20 },
    );
  },
};
