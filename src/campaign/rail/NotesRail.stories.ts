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
    const first = canvas.getByRole("button", { name: "Portability Exercise" });
    first.focus();
    await userEvent.keyboard("{End}{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("Sessions/Signal Under Glass.md");
  },
};
