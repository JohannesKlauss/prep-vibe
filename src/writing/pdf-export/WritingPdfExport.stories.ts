import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fireEvent, waitFor, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { primaryModifier, setViewport } from "../../../test/writing-screen";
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

async function openExport({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) {
  const mod = primaryModifier();
  await expect(canvas.queryByRole("button", { name: "Export PDF" })).toBeNull();
  await userEvent.keyboard(`{${mod}>}p{/${mod}}`);
  await canvas.findByRole("combobox", { name: "Search commands" });
  await userEvent.keyboard("pdf");
  await userEvent.click(await canvas.findByRole("option", { name: "Export PDF" }));

  return within(await within(document.body).findByRole("dialog", { name: "Export PDF" }));
}

export const SavesOnlyAfterRepainting: Story = {
  beforeEach: () => setViewport(1200, 850),
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.click(await canvas.findByRole("button", { name: "Station" }));
    const dialog = await openExport(context);
    const save = dialog.getByRole("button", { name: "Save PDF" });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 15_000 });

    const preview = dialog.getByRole("region", { name: "PDF preview" });
    const width = preview.style.width;
    const paper = dialog.getByLabelText<HTMLCanvasElement>("A4 page 1");
    const getContext = paper.getContext.bind(paper);

    try {
      paper.getContext = () => null;
      preview.style.width = preview.clientWidth > 420 ? "360px" : "480px";
      await expect(await dialog.findByText("Page unavailable")).toBeVisible();
      await expect(save).toBeDisabled();

      paper.getContext = getContext;
      await userEvent.click(dialog.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(save).toBeEnabled());
    } finally {
      paper.getContext = getContext;
      preview.style.width = width;
    }
  },
};

const retryWorkspace = glassStationWorkspaceFromNotes(
  new Map([
    ["Station.md", "See [Relay](Relay.md)."],
    ["Relay.md", "See [Log](Log.md)."],
    ["Log.md", "The relay is online."],
  ]),
);

let relayAvailable = false;

export const RetryDiscoversRecoveredLinks: Story = {
  args: {
    workspace: {
      ...retryWorkspace,
      async readNote(...args: Parameters<typeof retryWorkspace.readNote>) {
        const [, path] = args;

        if (path === "Relay.md" && !relayAvailable) {
          return Result.fail({ kind: "note-unavailable", message: "The relay is unavailable." });
        }

        return retryWorkspace.readNote(...args);
      },
    },
  },
  beforeEach: async () => {
    relayAvailable = false;
    await setViewport(1200, 850);
  },
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.click(await canvas.findByRole("button", { name: "Station" }));
    const dialog = await openExport(context);
    const title = await dialog.findByRole("textbox", { name: "Export title" });
    await userEvent.clear(title);
    await userEvent.type(title, "Relay reference");
    await expect(dialog.getByRole("checkbox", { name: "Include Log" })).not.toBeChecked();

    const retry = await dialog.findByRole("button", { name: "Retry preview" });
    relayAvailable = true;
    await userEvent.click(retry);
    await waitFor(() =>
      expect(dialog.getByRole("checkbox", { name: "Include Log" })).toBeChecked(),
    );
    await expect(dialog.getByRole("textbox", { name: "Export title" })).toHaveValue(
      "Relay reference",
    );
    await expect(dialog.queryByText("Links unchecked")).toBeNull();
  },
};

export const EditsRetireTheReviewedPreview: Story = {
  beforeEach: () => setViewport(1200, 850),
  play: async (context) => {
    const { canvas, userEvent } = context;
    await userEvent.click(await canvas.findByRole("button", { name: "Station" }));
    const launch = await canvas.findByRole("textbox", { name: "Campaign note" });
    launch.focus();
    const dialog = await openExport(context);
    const save = dialog.getByRole("button", { name: "Save PDF" });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 15_000 });

    await expect(dialog.queryByRole("combobox")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Detach Gallery" }));
    await expect(save).toBeDisabled();
    await expect(dialog.queryByRole("button", { name: "Detach Gallery" })).toBeNull();

    const search = dialog.getByRole("searchbox", { name: "Find a note" });
    await userEvent.type(search, "Dispatch");
    const dispatch = dialog.getByRole("checkbox", { name: "Include Dispatch Notes" });
    await expect(dispatch).not.toBeChecked();
    await userEvent.click(dialog.getByText("Dispatch Notes", { exact: true }));
    await expect(dispatch).toBeChecked();
    await expect(search).toHaveValue("Dispatch");
    await userEvent.clear(search);
    dispatch.focus();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");

    const outline = dialog.getByRole("list", { name: "Campaign notes in export order" });
    const order = () => Array.from(outline.children, (row) => row.getAttribute("data-export-note"));
    await expect(order()).toEqual([
      "Station.md",
      "Gallery.md",
      "Dispatch Notes.md",
      "Signal Log.md",
    ]);

    const grip = dispatch.closest("li")?.querySelector<HTMLElement>("[draggable=true]");

    if (!grip) throw new Error("Missing drag handle for Dispatch Notes.");
    const dataTransfer = new DataTransfer();
    await fireEvent.dragStart(grip, { dataTransfer });
    await fireEvent.dragOver(outline, {
      dataTransfer,
      clientY: outline.getBoundingClientRect().bottom,
    });
    const signal = dialog.getByRole("checkbox", { name: "Include Signal Log" });

    const aboveSignal = () =>
      dispatch.getBoundingClientRect().top < signal.getBoundingClientRect().top;

    await waitFor(() => expect(aboveSignal()).toBe(false));
    await fireEvent.dragEnd(grip, { dataTransfer });
    await waitFor(() => expect(aboveSignal()).toBe(true));

    await fireEvent.dragStart(grip, { dataTransfer });
    await fireEvent.dragOver(outline, {
      dataTransfer,
      clientY: outline.getBoundingClientRect().bottom,
    });
    await fireEvent.drop(outline, { dataTransfer });
    await expect(order()).toEqual([
      "Station.md",
      "Gallery.md",
      "Signal Log.md",
      "Dispatch Notes.md",
    ]);

    await userEvent.click(dialog.getByRole("checkbox", { name: "Include Station" }));
    await expect(dialog.getByRole("checkbox", { name: "Include Station" })).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Include Gallery" })).toBeChecked();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(launch).toHaveFocus());

    const reopened = await openExport(context);
    await expect(await reopened.findByRole("button", { name: "Detach Gallery" })).toBeVisible();
    await expect(
      reopened.getByRole("checkbox", { name: "Include Dispatch Notes" }),
    ).not.toBeChecked();
  },
};
