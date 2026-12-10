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
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const launcher = canvas.getByRole("button", { name: "Open Command Palette" });
    const search = canvas.getByRole("button", { name: "Search Notes…" });
    const mod = primaryModifier();
    const paletteShortcut = `{${mod}>}p{/${mod}}`;
    const searchShortcut = `{${mod}>}o{/${mod}}`;

    await expect(launcher).toHaveAttribute("aria-keyshortcuts", `${mod}+P`);
    await expect(search).toHaveAttribute("aria-keyshortcuts", `${mod}+O`);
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

    await userEvent.click(launcher);
    await expect(await canvas.findByRole("combobox", { name: "Search commands" })).toHaveFocus();
    await userEvent.click(await canvas.findByRole("option", { name: "New Note" }));
    await expect(await canvas.findByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(launcher).toHaveFocus());

    await userEvent.keyboard(paletteShortcut);
    await canvas.findByRole("dialog", { name: "Command Palette" });
    await userEvent.keyboard(paletteShortcut);
    await waitFor(() => expect(launcher).toHaveFocus());

    await userEvent.keyboard(searchShortcut);
    await expect(await canvas.findByRole("combobox", { name: "Search Notes" })).toHaveFocus();
    await userEvent.keyboard(searchShortcut);
    await waitFor(() => expect(launcher).toHaveFocus());
    await userEvent.click(search);
    await expect(await canvas.findByRole("combobox", { name: "Search Notes" })).toHaveFocus();
  },
};
