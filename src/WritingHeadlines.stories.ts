import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { editorScroller, setViewport } from "../test/writing-screen";
import { pfmMarker } from "./note-protection";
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
    const gallery = await navigation.findByRole("button", { name: "Jump to Explore the Gallery" });

    await userEvent.hover(gallery);
    await expect(await navigation.findByRole("tooltip")).toHaveTextContent(
      "The Relay Gallery Ask what the crew checks",
    );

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

    await setViewport(1080, 910);
    const last = navigation.getByRole("button", { name: "Jump to Relay Record 008" });

    await userEvent.click(last);
    canvas.getByRole("button", { name: "Edit" }).focus();
    await waitFor(async () => {
      await expect(last).toHaveAttribute("aria-current", "location");
      await expect(last).toHaveAttribute("tabindex", "0");
    });
  },
};

export const CustomBlockTitles: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));

    async function expectBlockTitles() {
      const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
      const marker = await navigation.findByRole("button", { name: "Jump to Signal Under Glass" });
      await userEvent.hover(marker);
      await expect(await navigation.findByRole("tooltip")).toHaveTextContent(
        "from the far side of the door. Mara Relay hazard Shift change The station is quiet.",
      );
    }

    await expectBlockTitles();
    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));
    await expectBlockTitles();
  },
};

function noteWithMarkdown(markdownLf: string) {
  const workspace = glassStationWorkspace();

  return {
    ...workspace,
    async openDraft(...args: Parameters<typeof workspace.openDraft>) {
      const result = await workspace.openDraft(...args);

      if (Result.isFailure(result) || result.value.kind !== "ready") return result;

      return Result.succeed({
        kind: "ready" as const,
        snapshot: {
          ...result.value.snapshot,
          markdownLf,
          lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf" as const),
        },
      });
    },
  };
}

export const ProtectedComments: Story = {
  args: {
    workspace: noteWithMarkdown(
      `${pfmMarker}\n\n# Before %%secret title%% arrival\n\nCrew %%secret body%% arrives.\n`,
    ),
  },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
    const marker = await navigation.findByRole("button", { name: "Jump to Before arrival" });

    await userEvent.hover(marker);
    await expect(await navigation.findByRole("tooltip")).toHaveTextContent("Crew arrives.");
  },
};

export const CustomBlockTitlePunctuation: Story = {
  args: {
    workspace: noteWithMarkdown(
      `${pfmMarker}\n\n# Arrival\n\nBefore.\n\n:::ReadAloud[---]\nPrivate body.\n:::\n\nAfter.\n`,
    ),
  },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
    await userEvent.hover(await navigation.findByRole("button", { name: "Jump to Arrival" }));
    await expect(await navigation.findByRole("tooltip")).toHaveTextContent("Before. --- After.");
  },
};

export const LinkedSummaryTitles: Story = {
  args: {
    workspace: noteWithMarkdown(
      [
        pfmMarker,
        "# Lore",
        "Write the story behind this.",
        '::NoteEmbed[Summary](destination="../Rooms/The%20Relay%20Gallery.md")',
        '::NoteEmbed[Summary](destination="../NPCs/Relay%20Custodian.md")',
        "Ask what the crew checks.",
      ].join("\n\n"),
    ),
  },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));

    async function expectSummaryTitles() {
      const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
      await userEvent.hover(await navigation.findByRole("button", { name: "Jump to Lore" }));
      await expect(await navigation.findByRole("tooltip")).toHaveTextContent(
        "Write the story behind this. The Relay Gallery Relay Custodian Ask what the crew checks.",
      );
    }

    await expectSummaryTitles();
    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));
    await expectSummaryTitles();
  },
};
