import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, waitFor, within } from "storybook/test";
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
    const headings = ["Factions", "Notes", "NPCs", "Rooms", "Sessions"];
    await expect(canvas.getAllByRole("heading")).toEqual(
      headings.map((name) => canvas.getByRole("heading", { name })),
    );
    const first = canvas.getByRole("button", { name: "Dispatch Notes" });
    first.focus();
    await userEvent.keyboard("{End}{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith(
      "Sessions/Signal Under Glass.md",
      expect.any(MouseEvent),
    );

    const notes = canvas.getByRole("button", { name: "Notes" });
    await userEvent.click(notes);
    notes.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(canvas.getByRole("button", { name: "Relay Custodian" })).toHaveFocus();

    canvas.getByRole("button", { name: "Station Command" }).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(canvas.getByRole("button", { name: "Relay Custodian" })).toHaveFocus();

    const firstSection = canvas.getByRole("button", { name: "Factions" });
    firstSection.focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(firstSection).toHaveFocus();
  },
};

export const NavigateFromNoteActions: Story = {
  args: { onRename: fn(() => true) },
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    const actions = canvas.getByRole("button", { name: "Actions for Dispatch Notes" });
    const previous = canvas.getByRole("button", { name: "Block source fallbacks" });
    const next = canvas.getByRole("button", { name: "Relay Custodian" });

    actions.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(next).toHaveFocus();

    actions.focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(previous).toHaveFocus();

    const menus = within(canvasElement.ownerDocument.body);
    actions.focus();
    await userEvent.keyboard("{Enter}");
    await menus.findByRole("menuitem", { name: "Rename Note…" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(actions).toHaveFocus());

    await userEvent.click(actions);
    await userEvent.click(await menus.findByRole("menuitem", { name: "Rename Note…" }));
    await expect(args.onRename).toHaveBeenCalledWith("Notes/Dispatch Notes.md");
  },
};
