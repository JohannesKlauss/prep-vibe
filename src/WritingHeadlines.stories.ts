import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { editorScroller, setViewport } from "../test/writing-screen";
import WritingScreen from "./WritingScreen.svelte";

const meta = {
  title: "Campaign/Headline Indicator",
  component: WritingScreen,
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const EditHeadlines: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080, 430),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
    const jump = navigation.getByRole("button", { name: "Jump to Relay Record 006" });
    await userEvent.hover(jump);
    await expect(await navigation.findByRole("tooltip")).toHaveTextContent(
      "The gallery lights pulse as the station repeats the recording.",
    );

    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);
    await userEvent.click(jump);
    await waitFor(async () => {
      const heading = canvas.getByRole("heading", { name: "Relay Record 006" });
      const top = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      await expect(top).toBeGreaterThanOrEqual(0);
      await expect(top).toBeLessThan(30);
    });
  },
};

export const ReadHeadlines: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080, 430),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));
    const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
    const reader = within(await canvas.findByRole("article", { name: "Note preview" }));
    const title = "Relay Record 006";
    const jump = await navigation.findByRole("button", { name: `Jump to ${title}` });

    await userEvent.click(jump);
    const heading = reader.getByRole("heading", { name: title });
    const adjacent = reader.getByRole("heading", { name: "Relay Record 007" });
    const next = navigation.getByRole("button", { name: "Jump to Relay Record 007" });
    const viewport = heading.parentElement?.parentElement;

    if (!viewport) throw new Error("Missing Read viewport.");

    const ink = getComputedStyle(heading).color;

    const markerIsWhite = (button: HTMLElement) => {
      const marker = button.firstElementChild;

      if (!marker) throw new Error("Missing heading marker.");

      return getComputedStyle(marker).backgroundColor === ink;
    };

    await waitFor(async () => {
      const top = heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      await expect(top).toBeCloseTo(24, 0);
    });

    viewport.scrollTop +=
      adjacent.getBoundingClientRect().top - viewport.getBoundingClientRect().bottom + 6;
    await waitFor(async () => {
      await expect(markerIsWhite(jump)).toBe(true);
      await expect(markerIsWhite(next)).toBe(true);
    });

    viewport.scrollTop +=
      heading.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top + 2;
    await waitFor(async () => {
      await expect(markerIsWhite(jump)).toBe(false);
      await expect(markerIsWhite(next)).toBe(true);
    });
  },
};
