import type { Meta, StoryObj } from "@storybook/svelte-vite";
import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
import { Result } from "@praha/byethrow";
import { expect, fn, within } from "storybook/test";
import { roomParentsWorkspace } from "../../../test/glass-station-workspace";
import { readingShortcut, setViewport } from "../../../test/writing-screen";
import WritingScreen from "../../writing/WritingScreen.svelte";

const meta = {
  title: "Campaign/Room Parents",
  component: WritingScreen,
  args: { workspace: roomParentsWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

export const KeyboardChooser: StoryObj<typeof meta> = {
  beforeEach: () => setViewport(1000),
  play: async ({ canvas, userEvent }) => {
    const room = await canvas.findByRole("button", { name: "The Relay Gallery" });
    await userEvent.click(room);

    const setParent = await canvas.findByRole("button", { name: "Set parent location…" });
    await userEvent.keyboard(readingShortcut());
    await userEvent.click(await canvas.findByRole("button", { name: "Set parent location…" }));
    await expect(canvas.getByRole("navigation", { name: "Campaign notes" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: "Set parent location…" })).toHaveFocus();

    await userEvent.keyboard(readingShortcut());
    await userEvent.click(setParent);
    await userEvent.keyboard("{ArrowDown}{Enter}");

    const changeParent = await canvas.findByRole("button", { name: "Change parent location" });
    await expect(changeParent).toHaveFocus();

    if (import.meta.env.MODE === "test") {
      const { userEvent: browserInput } = await import("vitest/browser");
      await browserInput.tab();
      await expect(canvas.getByRole("button", { name: "Detach from Location" })).toHaveFocus();
      await expect(
        await within(document.body).findByRole("tooltip", { name: "Detach from Location" }),
      ).toBeVisible();

      await browserInput.tab({ shift: true });
      await expect(changeParent).toHaveFocus();
      await expect(
        await within(document.body).findByRole("tooltip", { name: "Change parent location" }),
      ).toBeVisible();
    }
  },
};

async function dropRoom(room: HTMLElement, location: HTMLElement) {
  const { userEvent: browserInput } = await import("vitest/browser");
  await browserInput.pointer([
    { target: room, keys: "[MouseLeft>]" },
    { target: room, coords: { x: 24, y: 12 } },
    { target: location },
  ]);
  await expect(location).toHaveClass("drop-target", "destination");
  await browserInput.pointer("[/MouseLeft]");
}

export const PointerDrop: StoryObj<typeof meta> = {
  args: { workspace: roomParentsWorkspace() },
  beforeEach: () => setViewport(1000),
  play: async ({ canvas }) => {
    if (import.meta.env.MODE !== "test") return;

    const room = await canvas.findByRole("button", { name: "The Relay Gallery" });

    const location = canvas.getByRole("button", {
      name: "Glass Station and the outlying relay platforms",
    });

    await dropRoom(room, location);

    const grouped = await canvas.findByRole("button", { name: "The Relay Gallery" });
    await expect(grouped.closest("ul")?.previousElementSibling?.contains(location)).toBe(true);
  },
};

const staleRoom = roomParentsWorkspace();

export const StaleRoomDrop: StoryObj<typeof meta> = {
  args: {
    workspace: {
      ...staleRoom,
      readNote(handle, path) {
        return Result.pipe(
          staleRoom.readNote(handle, path),
          Result.map((snapshot) =>
            path === "Rooms/The Relay Gallery.md"
              ? { ...snapshot, markdownLf: snapshot.markdownLf.replace("type: room", "type: npc") }
              : snapshot,
          ),
        );
      },
      saveDraft: fn(staleRoom.saveDraft.bind(staleRoom)),
    } satisfies CampaignWorkspace,
  },
  beforeEach: () => setViewport(1000),
  play: async ({ canvas, args }) => {
    if (import.meta.env.MODE !== "test") return;

    const room = await canvas.findByRole("button", { name: "The Relay Gallery" });
    const originalGroup = room.closest("ul");

    const location = canvas.getByRole("button", {
      name: "Glass Station and the outlying relay platforms",
    });

    await dropRoom(room, location);

    await expect(
      await canvas.findByText("This Room has changed. Reopen it before changing its parent."),
    ).toBeVisible();
    const unchanged = canvas.getByRole("button", { name: "The Relay Gallery" });
    await expect(unchanged.closest("ul")).toBe(originalGroup);
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();
  },
};
