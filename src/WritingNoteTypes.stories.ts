import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect } from "storybook/test";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { setViewport } from "../test/writing-screen";
import WritingScreen from "./WritingScreen.svelte";

const meta = {
  title: "Campaign/Note Types",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

const locationTitle = "Glass Station and the outlying relay platforms";

function titleLayout(title: HTMLElement) {
  const { left, height } = title.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
  const label = getComputedStyle(title, "::before");

  return {
    left,
    lines: height / lineHeight,
    label: label.content,
    size: label.fontSize,
    baseline: label.verticalAlign,
    offset: new DOMMatrixReadOnly(label.transform === "none" ? undefined : label.transform).m41,
  };
}

const locationLabel = { label: '"Location" / ""', size: "11px", baseline: "baseline", offset: -12 };

export const WrappedTitle: StoryObj<typeof meta> = {
  beforeEach: () => setViewport(390),
  play: async ({ canvas, userEvent }) => {
    const open = async (name: string) => {
      await userEvent.click(await canvas.findByRole("button", { name: "Notes rail" }));
      await userEvent.click(await canvas.findByRole("button", { name }));

      return canvas.findByRole("heading", { name });
    };

    const edit = titleLayout(await open(locationTitle));
    await expect(edit).toMatchObject(locationLabel);
    await expect(edit.lines).toBeGreaterThan(1.9);
    await expect(edit.left).toBeGreaterThanOrEqual(62);

    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    const read = titleLayout(await canvas.findByRole("heading", { name: locationTitle }));
    await expect(read).toMatchObject(locationLabel);
    await expect(read.lines).toBeGreaterThan(1.9);
    await expect(read.left).toBeCloseTo(edit.left);

    const general = titleLayout(await open("Signal at Glass Station"));
    await expect(general.label).toBe("none");
    await expect(general.left).toBeLessThan(edit.left);

    await userEvent.click(canvas.getByRole("button", { name: "Read" }));

    const generalRead = titleLayout(
      await canvas.findByRole("heading", { name: "Signal at Glass Station" }),
    );

    await expect(generalRead.label).toBe("none");
    await expect(generalRead.left).toBeLessThan(read.left);
  },
};
