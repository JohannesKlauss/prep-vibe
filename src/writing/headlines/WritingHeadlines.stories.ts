import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import {
  editorScroller,
  readingShortcut,
  selectNodeText,
  setViewport,
} from "../../../test/writing-screen";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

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

    jump.focus();
    await userEvent.keyboard("{ArrowDown}");
    const next = navigation.getByRole("button", { name: "Jump to Relay Record 007" });
    await expect(next).toHaveFocus();
    await expect(await navigation.findByRole("tooltip")).toHaveTextContent("Relay Record 007");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(navigation.queryByRole("tooltip")).toBeNull());
    await expect(next).toHaveFocus();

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
    await userEvent.keyboard(readingShortcut());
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
    viewport.focus();
    await waitFor(async () => {
      await expect(last).toHaveAttribute("aria-current", "location");
      await expect(last).toHaveAttribute("tabindex", "0");
    });
  },
};

function expectTitlesInBothModes(
  note: string,
  heading: string,
  excerpt: string,
): NonNullable<Story["play"]> {
  return async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: note }));

    async function expectBlockTitles() {
      const navigation = within(await canvas.findByRole("navigation", { name: "Note headings" }));
      const marker = await navigation.findByRole("button", { name: `Jump to ${heading}` });
      await userEvent.hover(marker);
      await expect(await navigation.findByRole("tooltip")).toHaveTextContent(excerpt);
    }

    await expectBlockTitles();
    await userEvent.keyboard(readingShortcut());
    await canvas.findByRole("article", { name: "Note preview" });
    await expectBlockTitles();
  };
}

export const CustomBlockTitles: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: expectTitlesInBothModes(
    "Signal Under Glass",
    "Signal Under Glass",
    "from the far side of the door. Mara Relay hazard Shift change The station is quiet.",
  ),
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

export const EmptyHeadingPlaceholder: Story = {
  args: { workspace: noteWithMarkdown(`${pfmMarker}\n\n# Arrival\n\nRelay notes`) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const content = within(editor);
    const prose = await content.findByText("Relay notes");
    editor.focus();
    selectNodeText(prose.firstChild, "Relay notes".length, "Relay notes".length);

    await userEvent.keyboard("{Enter}{Enter}#");
    await expect(content.getByText("#", { exact: true })).toBeVisible();
    await expect(content.queryByText("Heading 1")).toBeNull();

    await userEvent.keyboard(" ");
    await expect(content.getByText("Heading 1")).toBeVisible();

    await userEvent.keyboard("{Backspace}# ");
    await expect(content.getByText("Heading 2")).toBeVisible();

    await userEvent.keyboard("X");
    await expect(content.getByRole("heading", { name: "X", level: 2 })).toBeVisible();
    await expect(content.queryByText("Heading 2")).toBeNull();

    await userEvent.keyboard("{Backspace}");
    await expect(content.getByText("Heading 2")).toBeVisible();

    await userEvent.keyboard("{Backspace}");
    await expect(content.getByText("##", { exact: true })).toBeVisible();
    await expect(content.queryByText("Heading 2")).toBeNull();
  },
};

export const ProtectedComments: Story = {
  args: {
    workspace: noteWithMarkdown(
      `${pfmMarker}\n\n# Before <!-- secret title --> arrival\n\nCrew <!-- secret body --> arrives.\n`,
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
      [
        pfmMarker,
        "# Arrival",
        "Before.",
        ":::ReadAloud[---]\nPrivate body.\n:::",
        ":::ReadAloud[Quiet **watch**<!-- hidden -->]\nPrivate body.\n:::",
        "After.",
      ].join("\n\n"),
    ),
  },
  beforeEach: () => setViewport(1080),
  play: expectTitlesInBothModes(
    "Signal at Glass Station",
    "Arrival",
    "Before. --- Quiet watch After.",
  ),
};

const linkedTitlesWorkspace = noteWithMarkdown(
  [
    pfmMarker,
    "# Lore",
    "Write the story behind this.",
    [
      '::NoteEmbed[Summary](destination="../Rooms/The%20Relay%20Gallery.md")',
      '<NoteEmbed destination="../NPCs/Relay%20Custodian.md" />',
      '::NpcStatBlock[Mara](note="../NPCs/Relay%20Custodian.md")',
    ].join("\n"),
    "Ask what the crew checks.",
    '::NoteEmbed[Block](destination="../Factions/Station%20Command.md", anchor="e61ac0d2-8b78-4fe6-8a11-38d81dca588b")',
    "Continue.",
    "Check H~2~O.",
  ].join("\n\n"),
);

const saveLinkedTitles = fn((draft: Parameters<typeof linkedTitlesWorkspace.saveDraft>[0]) =>
  linkedTitlesWorkspace.saveDraft(draft),
);

export const LinkedNoteTitles: Story = {
  args: { workspace: { ...linkedTitlesWorkspace, saveDraft: saveLinkedTitles } },
  beforeEach: () => setViewport(1080),
  play: async (context) => {
    await expectTitlesInBothModes(
      "Signal at Glass Station",
      "Lore",
      "Write the story behind this. The Relay Gallery Relay Custodian Mara Ask what the crew checks. Station Command Continue.",
    )(context);
    const reader = within(await context.canvas.findByRole("article", { name: "Note preview" }));

    await expect(await reader.findByRole("heading", { name: "The Relay Gallery" })).toBeVisible();
    await expect(reader.getByRole("complementary", { name: "NPC stat block" })).toHaveTextContent(
      "Mara",
    );
    await expect(reader.getByRole("complementary", { name: "Linked block" })).toHaveTextContent(
      "Station Command",
    );
    await expect(await context.canvas.findByRole("tooltip")).toHaveTextContent("Check H2O.");
    await expect(saveLinkedTitles).not.toHaveBeenCalled();
  },
};
