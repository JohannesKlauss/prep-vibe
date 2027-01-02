import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import {
  editorScroller,
  primaryModifier,
  readingShortcut,
  setViewport,
} from "../../../test/writing-screen";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Writing/Find in Note",
  component: WritingScreen,
  args: {
    workspace: glassStationWorkspaceFromNotes(
      new Map([
        ["Notes/Relay.md", `${pfmMarker}\n\n## **Signal**\n\nAnother signal.\n\n<!-- signal -->`],
        ["Notes/Log.md", "The signal is lost."],
      ]),
    ),
  },
} satisfies Meta<typeof WritingScreen>;

export default meta;

export const FindInNote: StoryObj<typeof meta> = {
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Relay" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const mod = primaryModifier();
    const shortcut = `{${mod}>}f{/${mod}}`;
    editor.focus();
    await userEvent.keyboard(shortcut);
    const bar = within(await canvas.findByRole("search", { name: "Find in note" }));
    const input = bar.getByRole("textbox", { name: "Find in note" });
    const status = bar.getByRole("status");
    await expect(input).toHaveFocus();
    await userEvent.keyboard("GNa");
    await expect(status).toHaveTextContent("1 of 2");
    await expect(editor.querySelector(".find-current")).toHaveTextContent("gna");
    await expect(editor.querySelector(".find-match")).toHaveTextContent("gna");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect(status).toHaveTextContent("2 of 2");
    await userEvent.keyboard("{Enter}");
    await expect(status).toHaveTextContent("1 of 2");
    await userEvent.click(bar.getByRole("button", { name: "Next match" }));
    await expect(status).toHaveTextContent("2 of 2");
    await expect(input).toHaveFocus();
    await userEvent.keyboard(shortcut);
    await userEvent.keyboard("[[");
    await expect(status).toHaveTextContent("No matches");
    await expect(bar.getByRole("button", { name: "Next match" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(editor).toHaveFocus();
    await expect(canvas.queryByRole("search", { name: "Find in note" })).toBeNull();

    const view = EditorView.findFromDOM(editor);

    if (!view) throw new Error("Missing editor");

    const selection = {
      anchor: 0,
      head: view.state.sliceDoc().indexOf("Signal") + "Signal".length,
    };

    view.dispatch({ selection });
    await userEvent.click(canvas.getByRole("button", { name: /Find in Note/ }));
    const reopened = canvas.getByRole("textbox", { name: "Find in note" });
    await expect(reopened).toHaveValue("Signal");
    const next = canvas.getByRole("button", { name: "Next match" });
    await userEvent.keyboard("{Enter}");
    await expect(view.state.selection.main).toMatchObject(selection);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect(view.state.selection.main).toMatchObject(selection);
    await userEvent.click(next);
    await expect(view.state.selection.main).toMatchObject(selection);
    await userEvent.keyboard("{Escape}");
    await expect(view.state.selection.main).toMatchObject(selection);
    await userEvent.keyboard(shortcut);
    await userEvent.keyboard("signal");
    await expect(editor.querySelector(".find-current")).toHaveTextContent("Signal");
    await userEvent.click(canvas.getByRole("button", { name: "Log" }));
    await waitFor(() => expect(canvas.queryByRole("search", { name: "Find in note" })).toBeNull());
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Campaign note" })).toHaveTextContent(
        "The signal is lost.",
      ),
    );
    await expect(
      canvas.getByRole("textbox", { name: "Campaign note" }).querySelector(".find-current"),
    ).toBeNull();
    await userEvent.keyboard(readingShortcut());
    await canvas.findByRole("article", { name: "Note preview" });
    await userEvent.keyboard(shortcut);
    await expect(canvas.queryByRole("search", { name: "Find in note" })).toBeNull();
  },
};

const rows = Array.from(
  { length: 100 },
  (_, index) => `${index + 1}. ${index === 54 ? "Beacon" : "Quiet"}`,
);

export const FindTableOutcome: StoryObj<typeof meta> = {
  args: {
    workspace: glassStationWorkspaceFromNotes(
      new Map([
        [
          "Notes/Log.md",
          `Beacon\n\n:::RandomTable[Signals]\n\nLayout: 1\n\n${rows.join("\n")}\n\n:::`,
        ],
      ]),
    ),
  },
  beforeEach: () => setViewport(1080, 480),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Log" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);
    editor.focus();
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}f{/${mod}}Beacon{Enter}`);
    const bar = within(await canvas.findByRole("search", { name: "Find in note" }));
    await expect(bar.getByRole("status")).toHaveTextContent("2 of 2");
    const outcome = await canvas.findByText("Beacon", { selector: ".outcome span" });
    await waitFor(async () => {
      const bounds = outcome.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      await expect(bounds.top).toBeGreaterThanOrEqual(viewport.top);
      await expect(bounds.bottom).toBeLessThanOrEqual(viewport.bottom);
    });

    await userEvent.click(canvas.getByRole("button", { name: "Edit random table" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Cancel" }));
    await waitFor(async () => {
      const [match] = Array.from(CSS.highlights.get("find-current") ?? []);
      await expect(match?.startContainer.isConnected).toBe(true);
      await expect(match?.startContainer.textContent).toBe("Beacon");
    });
  },
};
