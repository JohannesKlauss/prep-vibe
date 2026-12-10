import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn } from "storybook/test";
import { glassStationNotes } from "../../../test/glass-station-workspace";
import NotesRail from "./NotesRail.svelte";

const meta = {
  title: "Campaign/Notes Rail",
  component: NotesRail,
  args: { notes: glassStationNotes, onSelect: fn() },
} satisfies Meta<typeof NotesRail>;

export default meta;

type Story = StoryObj<typeof meta>;

export const GroupedNotes: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Factions",
      "Notes",
      "NPCs",
      "Rooms",
      "Sessions",
    ]);
    const first = canvas.getByRole("button", { name: "Dispatch Notes" });
    first.focus();
    await userEvent.keyboard("{End}{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("Sessions/Signal Under Glass.md");
  },
};

export const NavigateFromNoteActions: Story = {
  args: { onRename: fn(() => true) },
  play: async ({ canvas, userEvent }) => {
    const actions = canvas.getByRole("button", { name: "Actions for Dispatch Notes" });
    const previous = canvas.getByRole("button", { name: "Block source fallbacks" });
    const next = canvas.getByRole("button", { name: "Relay Custodian" });

    actions.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(next).toHaveFocus();

    actions.focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(previous).toHaveFocus();
  },
};
