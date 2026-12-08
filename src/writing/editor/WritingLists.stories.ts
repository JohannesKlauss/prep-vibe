import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Campaign/Writing Lists",
  component: WritingScreen,
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WrappedBullets: Story = {
  args: {
    workspace: glassStationWorkspace(
      undefined,
      new Map([
        [
          "Sessions/Signal at Glass Station.md",
          `${pfmMarker}\n\n# Signal at Glass Station\n\n## Background Events\n\n` +
            "- Gateway sensors pick up a second transmission from the abandoned station while the crew waits by the loading bay for the relief shuttle.\n" +
            "  - The watch officer logs the signal and asks station control to confirm whether the maintenance crew is still aboard the relay platform.\n",
        ],
      ]),
    ),
  },
  beforeEach: () => setViewport(900),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));

    for (const opening of ["Gateway sensors", "The watch officer"]) {
      const item = await canvas.findByText(new RegExp(`^${opening}`));
      const text = item.lastChild;

      if (!(text instanceof Text)) {
        throw new Error("Missing bullet text.");
      }

      const range = document.createRange();
      range.setStart(text, text.data.indexOf(opening));
      range.setEnd(text, text.length);
      const [first, ...continuations] = range.getClientRects();

      await expect(continuations.length).toBeGreaterThan(0);

      for (const continuation of continuations) {
        await expect(continuation.left).toBeCloseTo(first.left, 0);
      }
    }
  },
};
