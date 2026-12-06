import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, within } from "storybook/test";
import { roomParentsWorkspace } from "../test/glass-station-workspace";
import { setViewport } from "../test/writing-screen";
import WritingScreen from "./WritingScreen.svelte";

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
    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Set parent location…" }));
    await expect(canvas.getByRole("navigation", { name: "Campaign notes" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: "Set parent location…" })).toHaveFocus();

    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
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

export const PointerDrop: StoryObj<typeof meta> = {
  args: { workspace: roomParentsWorkspace() },
  beforeEach: () => setViewport(1000),
  play: async ({ canvas }) => {
    if (import.meta.env.MODE !== "test") return;

    const { userEvent: browserInput } = await import("vitest/browser");
    const room = await canvas.findByRole("button", { name: "The Relay Gallery" });

    const location = canvas.getByRole("button", {
      name: "Glass Station and the outlying relay platforms",
    });

    await browserInput.pointer([
      { target: room, keys: "[MouseLeft>]" },
      { target: room, coords: { x: 24, y: 12 } },
      { target: location },
    ]);
    await expect(location).toHaveClass("drop-target", "destination");
    await browserInput.pointer("[/MouseLeft]");

    const grouped = await canvas.findByRole("button", { name: "The Relay Gallery" });
    await expect(grouped.closest("ul")?.previousElementSibling).toBe(location);
  },
};
