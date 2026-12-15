import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import guideUrl from "../../../test/fixtures/pdf/glass-station-field-guide.pdf?url";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Campaign/PDFs",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ThumbnailAlignment: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1440, 900),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("region", { name: "PDFs" });
    const picker = canvas.getByLabelText<HTMLInputElement>("Choose PDFs to import");
    const bytes = await (await fetch(guideUrl)).arrayBuffer();
    await userEvent.upload(
      picker,
      new File([bytes], "Field Guide.pdf", { type: "application/pdf" }),
    );
    await waitFor(
      async () => {
        const error = canvas.queryByRole("alert");
        await expect(error?.textContent ?? "").toBe("");
        await expect(
          canvas.getByRole("tab", { name: "Field Guide", selected: true }),
        ).toBeVisible();
      },
      { timeout: 10_000 },
    );

    const page = await canvas.findByLabelText("Page 1 of Field Guide.pdf");
    const strip = canvas.getByRole("navigation", { name: "PDF pages" });
    const first = strip.querySelector("button");

    if (!first) throw new Error("PDF thumbnail missing");

    first.focus();
    await expect(first).toHaveFocus();

    const aligned = async () => {
      await expect(page).toHaveAttribute("data-rendered-page", "1");
      const paper = page.getBoundingClientRect();
      const thumbnail = first.getBoundingClientRect();
      await expect(Math.abs(paper.left - thumbnail.right - 12)).toBeLessThan(2);
      await expect(Math.abs(paper.top - thumbnail.top)).toBeLessThan(2);
    };

    await waitFor(aligned);

    const originalWidth = page.getBoundingClientRect().width;
    await userEvent.click(canvas.getByRole("button", { name: "Zoom in" }));
    await waitFor(async () => {
      await expect(page.getBoundingClientRect().width).toBeGreaterThan(originalWidth);
      await aligned();
    });

    const viewport = canvas.getByRole("region", { name: "PDF page" });
    viewport.focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(await canvas.findByLabelText("Page 2 of Field Guide.pdf")).toBeVisible();
  },
};
