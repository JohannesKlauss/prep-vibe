import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn } from "storybook/test";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import WritingScreen from "./WritingScreen.svelte";

const meta = {
  title: "Campaign/Writing Screen",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

async function setViewport(width: number) {
  if (import.meta.env.MODE === "test") {
    const { page } = await import("vitest/browser");
    await page.viewport(width, 800);
  }
}

function keyboardCommand(key: string) {
  return async (invokeCommand: () => void) => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.altKey && event.key === key) {
        event.preventDefault();
        invokeCommand();
      }
    };

    window.addEventListener("keydown", shortcut);

    return () => window.removeEventListener("keydown", shortcut);
  };
}

export const Wide: Story = {
  args: {
    subscribeToOpenFolder: keyboardCommand("o"),
    subscribeToToggleRail: keyboardCommand("r"),
    workspace: {
      ...glassStationWorkspace(),
      chooseAndOpen: fn(async () => {
        document.querySelector("main")?.focus();

        return Result.succeed(Option.none());
      }),
    },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    const note = await canvas.findByRole("button", { name: "Signal at Glass Station" });
    note.focus();
    await userEvent.keyboard("{Enter}");
    await expect(
      await canvas.findByRole("heading", { name: "Signal at Glass Station" }),
    ).toBeVisible();

    await userEvent.keyboard("{Alt>}o{/Alt}");
    await expect(args.workspace.chooseAndOpen).toHaveBeenCalledOnce();
    await expect(note).toHaveFocus();
    await expect(note).toHaveAttribute("aria-current", "true");

    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect(canvas.queryByRole("navigation", { name: "Campaign notes" })).toBeNull();
    await expect(canvas.getByRole("main")).toHaveFocus();
    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect(canvas.getByRole("navigation", { name: "Campaign notes" })).toBeVisible();
  },
};

export const Compact: Story = {
  beforeEach: () => setViewport(700),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("button", { name: "Notes rail" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByRole("navigation", { name: "Campaign notes" })).toBeNull();

    toggle.focus();
    await userEvent.keyboard("{Enter}{Tab}");
    const rail = canvas.getByRole("navigation", { name: "Campaign notes" });
    await expect(rail).toBeVisible();
    await expect(rail.getElementsByTagName("button")[0]).toHaveFocus();
    await userEvent.keyboard("{End}{Enter}");
    await expect(
      await canvas.findByRole("heading", { name: "Signal at Glass Station" }),
    ).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.getByRole("main")).toHaveFocus();
  },
};

export const LostFolder: Story = {
  args: {
    workspace: glassStationWorkspace(
      Result.fail({ kind: "folder-unavailable", message: "The last campaign is unavailable." }),
    ),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The last campaign is unavailable.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Choose Folder…" }));
    await expect(
      await canvas.findByRole("button", { name: "Signal at Glass Station" }),
    ).toBeVisible();
  },
};
