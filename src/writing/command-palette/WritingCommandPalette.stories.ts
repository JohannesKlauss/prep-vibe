import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { primaryModifier, setViewport } from "../../../test/writing-screen";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Writing/Command Palette",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

export const CreateFromPalette: StoryObj<typeof meta> = {
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    const note = await canvas.findByRole("button", { name: "Signal Under Glass" });
    const mod = primaryModifier();
    const keyLabel = mod === "Meta" ? "⌘" : "Ctrl+";
    const paletteShortcut = `{${mod}>}p{/${mod}}`;
    const searchShortcut = `{${mod}>}o{/${mod}}`;

    await expect(canvas.queryByRole("button", { name: "Open Command Palette" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Search Notes…" })).toBeNull();
    const shortcuts = canvas.getByLabelText("Active shortcuts");
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts).toHaveTextContent(`${keyLabel}P Command Palette`);
    await expect(shortcuts).toHaveTextContent(`${keyLabel}O Search Notes`);

    await userEvent.keyboard(paletteShortcut);
    await canvas.findByRole("option", { name: "New Note" });
    await expect(canvas.queryByRole("option", { name: "Export PDF" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(canvas.queryByRole("dialog", { name: "Command Palette" })).toBeNull(),
    );

    await userEvent.click(note);
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard(paletteShortcut);
    const dialog = within(await canvas.findByRole("dialog", { name: "Command Palette" }));
    const query = dialog.getByRole("combobox", { name: "Search commands" });
    await expect(query).toHaveFocus();

    await userEvent.keyboard("zzzz{Enter}");
    await expect(dialog.getByRole("status")).toHaveTextContent("No matching commands.");
    await expect(query).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(editor).toHaveFocus());

    await userEvent.keyboard(paletteShortcut);
    const reopened = await canvas.findByRole("combobox", { name: "Search commands" });
    await userEvent.keyboard("new");
    await canvas.findByRole("option", { name: "New Note", selected: true });

    reopened.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await userEvent.keyboard("{Enter}{Escape}");
    await expect(reopened).toHaveFocus();
    reopened.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard(paletteShortcut);
    await expect(canvas.queryByRole("dialog", { name: "Command Palette" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(editor).toHaveFocus());

    await userEvent.keyboard(paletteShortcut);
    await expect(await canvas.findByRole("combobox", { name: "Search commands" })).toHaveFocus();
    await userEvent.click(await canvas.findByRole("option", { name: "New Note" }));
    await expect(await canvas.findByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(editor).toHaveFocus());

    await userEvent.keyboard(paletteShortcut);
    await canvas.findByRole("dialog", { name: "Command Palette" });
    await userEvent.keyboard(paletteShortcut);
    await waitFor(() => expect(editor).toHaveFocus());

    await userEvent.keyboard(searchShortcut);
    await expect(await canvas.findByRole("combobox", { name: "Search Notes" })).toHaveFocus();
    await userEvent.keyboard(searchShortcut);
    await waitFor(() => expect(editor).toHaveFocus());
  },
};

export const RollDiceWithoutCanvas: StoryObj<typeof meta> = {
  beforeEach: async () => {
    await setViewport(1080);

    const canvas = HTMLCanvasElement.prototype;
    const context = Object.getOwnPropertyDescriptor(canvas, "getContext");

    if (!context) throw new Error("Expected the browser canvas context method.");

    Object.defineProperty(canvas, "getContext", { ...context, value: () => null });

    return () => {
      Object.defineProperty(canvas, "getContext", context);
    };
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const text = editor.textContent;
    const mod = primaryModifier();

    editor.focus();
    await userEvent.keyboard(`{${mod}>}p{/${mod}}`);
    await canvas.findByRole("combobox", { name: "Search commands" });
    await userEvent.keyboard("d100");
    await userEvent.click(await canvas.findByRole("option", { name: "Roll d100" }));

    await waitFor(() => expect(editor).toHaveFocus());

    const announcement = await canvas.findByText(
      /^Rolled d100\. Result \d+\.$/,
      {},
      {
        timeout: 2500,
      },
    );

    await expect(announcement).toHaveAttribute("role", "status");
    const faces = canvasElement.querySelectorAll("[data-roll-style='spotlight'] [data-die-face]");
    const labels = Array.from(faces, (face) => face.textContent);
    const total = labels.reduce((sum, label) => sum + Number(label), 0) || 100;

    await expect(labels).toEqual([expect.stringMatching(/^\d0$/), expect.stringMatching(/^\d$/)]);
    await expect(announcement).toHaveTextContent(`Rolled d100. Result ${total}.`);
    await expect(editor.textContent).toBe(text);
  },
};
