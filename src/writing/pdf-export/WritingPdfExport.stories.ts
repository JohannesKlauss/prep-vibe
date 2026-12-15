import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fireEvent, waitFor, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Campaign/PDF Export",
  component: WritingScreen,
  args: {
    workspace: glassStationWorkspaceFromNotes(
      new Map([
        [
          "Station.md",
          "---\ntype: location\n---\n\nSee [Gallery](Gallery.md) and [Signal Log](Signal%20Log.md).",
        ],
        ["Gallery.md", "---\ntype: room\nparent: Station.md\n---\n\nThe glass hums."],
        ["Signal Log.md", "Relay one repeats the station call."],
        ["Dispatch Notes.md", "A relief shuttle is waiting."],
      ]),
    ),
  },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const EditsRetireTheReviewedPreview: Story = {
  beforeEach: () => setViewport(1200, 850),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Station" }));
    const launch = canvas.getByRole("button", { name: "Export PDF" });
    await userEvent.click(launch);

    const body = within(document.body);
    const dialog = within(await body.findByRole("dialog", { name: "Export PDF" }));
    const save = dialog.getByRole("button", { name: "Save PDF" });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 15_000 });

    const galleryHeading = dialog.getByRole<HTMLSelectElement>("combobox", {
      name: "Heading level for Gallery",
    });

    await expect(galleryHeading).toHaveValue("2");
    await userEvent.selectOptions(galleryHeading, "4");
    await expect(save).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Detach Gallery" }));
    await expect(dialog.getByRole("combobox", { name: "Heading level for Gallery" })).toHaveValue(
      "4",
    );

    const search = dialog.getByRole("searchbox", { name: "Find a note" });
    await userEvent.type(search, "Dispatch");
    await userEvent.click(dialog.getByRole("button", { name: "Add Dispatch Notes" }));
    const dispatch = dialog.getByRole("checkbox", { name: "Include Dispatch Notes" });
    dispatch.focus();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");

    const outline = dialog.getByRole("list", { name: "Campaign notes in export order" });
    const order = () => Array.from(outline.children, (row) => row.getAttribute("data-export-note"));
    await expect(order()).toEqual([
      "Station.md",
      "Signal Log.md",
      "Dispatch Notes.md",
      "Gallery.md",
    ]);

    const grip = dispatch.closest("li")?.querySelector<HTMLElement>("[draggable=true]");

    if (!grip) throw new Error("Missing drag handle for Dispatch Notes.");
    const dataTransfer = new DataTransfer();
    await fireEvent.dragStart(grip, { dataTransfer });
    await fireEvent.dragOver(outline, {
      dataTransfer,
      clientY: outline.getBoundingClientRect().bottom,
    });
    await fireEvent.drop(outline, { dataTransfer });
    await expect(order()).toEqual([
      "Station.md",
      "Signal Log.md",
      "Gallery.md",
      "Dispatch Notes.md",
    ]);

    await userEvent.click(dialog.getByRole("checkbox", { name: "Include Station" }));
    await expect(
      dialog.queryByRole("checkbox", { name: "Include Station" }),
    ).not.toBeInTheDocument();
    await expect(dialog.getByRole("checkbox", { name: "Include Gallery" })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(launch).toHaveFocus());

    await userEvent.click(launch);
    const reopened = within(await body.findByRole("dialog", { name: "Export PDF" }));
    await expect(await reopened.findByRole("button", { name: "Detach Gallery" })).toBeVisible();
    await expect(reopened.getByRole("combobox", { name: "Heading level for Gallery" })).toHaveValue(
      "2",
    );
    await expect(reopened.queryByRole("checkbox", { name: "Include Dispatch Notes" })).toBeNull();
  },
};
