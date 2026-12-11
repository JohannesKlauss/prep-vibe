import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { primaryModifier, readingShortcut, setViewport } from "../../../test/writing-screen";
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
