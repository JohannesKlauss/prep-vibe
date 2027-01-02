import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { Result } from "@praha/byethrow";
import { expect, fn, mocked, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import guideUrl from "../../../test/fixtures/pdf/glass-station-field-guide.pdf?url";
import missingFirstPageUrl from "../../../test/fixtures/pdf/missing-first-page.pdf?url";
import type { CampaignPdfStore, PdfMutationError } from "../../workspace/campaign-pdf-store";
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

export const ScrollThumbnails: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1280, 720),
  play: async ({ canvas, userEvent }) => {
    const { pdfmake } = await import("../pdf-export/pdf-fonts");

    const content = Array.from({ length: 24 }, (_, index) => ({
      text: `Page ${index + 1}`,
      pageBreak: index ? ("before" as const) : undefined,
    }));

    const bytes = await pdfmake.createPdf({ content }).getBuffer();
    await canvas.findByRole("region", { name: "PDFs" });
    await userEvent.upload(
      canvas.getByLabelText<HTMLInputElement>("Choose PDFs to import"),
      new File([new Uint8Array(bytes)], "Guide.pdf", { type: "application/pdf" }),
    );

    const viewport = await canvas.findByRole("region", { name: "PDF page" });
    const strip = await canvas.findByRole("navigation", { name: "PDF pages" });
    const page = await canvas.findByLabelText("Page 1 of Guide.pdf");
    await waitFor(() => expect(page).toHaveAttribute("data-rendered-page", "1"));
    const top = strip.getBoundingClientRect().top;
    viewport.scrollTop = viewport.scrollHeight;
    const bottom = viewport.scrollTop;
    await expect(bottom).toBeGreaterThan(0);
    await expect(strip.getBoundingClientRect().top).toBe(top);

    const first = canvas.getByRole("button", { name: "Go to page 1" });
    const last = canvas.getByRole("button", { name: "Go to page 24" });
    await expect(last.querySelector("canvas")).toBeNull();
    strip.scrollTop = strip.scrollHeight;
    await waitFor(() =>
      expect(last.querySelector("canvas")).toHaveAttribute("data-rendered-page", "24"),
    );
    await waitFor(() => expect(first.querySelector("canvas")).toBeNull());
    await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      viewport.getBoundingClientRect().bottom,
    );
    await expect(viewport.scrollTop).toBe(bottom);
    await userEvent.click(last);
    await expect(await canvas.findByLabelText("Page 24 of Guide.pdf")).toBeVisible();
    viewport.focus();
    await userEvent.tab();
    await expect(last).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect(first).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(last).toHaveFocus();
    await userEvent.keyboard("{Home}{ArrowDown}");
    await expect(canvas.getByRole("button", { name: "Go to page 2" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(first).toHaveFocus();
    await expect(last).toHaveAttribute("aria-current", "page");
    await userEvent.tab();
    await expect(strip.contains(document.activeElement)).toBe(false);
    const number = canvas.getByRole("spinbutton", { name: "Page number" });
    await userEvent.clear(number);
    await userEvent.type(number, "1{Enter}");
    await waitFor(() => expect(first).toHaveAttribute("aria-current", "page"));
    await expect(strip.scrollTop).toBe(0);
  },
};

const validationWorkspace = glassStationWorkspace();

export const RejectMissingFirstPage: Story = {
  args: {
    workspace: {
      ...validationWorkspace,
      importPdf: fn<CampaignPdfStore["importPdf"]>((request) =>
        validationWorkspace.importPdf(request),
      ),
    },
  },
  play: async ({ args, canvas, userEvent }) => {
    const picker = canvas.getByLabelText<HTMLInputElement>("Choose PDFs to import");
    const bytes = await (await fetch(missingFirstPageUrl)).arrayBuffer();
    await canvas.findByRole("region", { name: "PDFs" });
    await userEvent.upload(picker, new File([bytes], "Missing first page.pdf"));

    await expect(await canvas.findByRole("alert")).toHaveTextContent("couldn’t open");
    await expect(args.workspace.importPdf).not.toHaveBeenCalled();
  },
};

function pendingFailure() {
  let fail = (_message: string) => {};

  const result = new Promise<Result.Result<never, PdfMutationError>>((resolve) => {
    fail = (message) => resolve(Result.fail({ kind: "write-failed", message }));
  });

  return { result, fail };
}

export const PendingMutationDialogs: Story = {
  args: {
    workspace: {
      ...glassStationWorkspace(),
      renamePdf: fn<CampaignPdfStore["renamePdf"]>(),
      deletePdf: fn<CampaignPdfStore["deletePdf"]>(),
    },
  },
  play: async ({ args, canvas, userEvent }) => {
    const renaming = pendingFailure();
    const deleting = pendingFailure();
    mocked(args.workspace.renamePdf).mockReturnValue(renaming.result);
    mocked(args.workspace.deletePdf).mockReturnValue(deleting.result);
    const body = within(document.body);
    await canvas.findByRole("region", { name: "PDFs" });
    const picker = canvas.getByLabelText<HTMLInputElement>("Choose PDFs to import");
    const bytes = await (await fetch(guideUrl)).arrayBuffer();
    await userEvent.upload(picker, new File([bytes], "Field Guide.pdf"));
    const actions = await canvas.findByRole("button", { name: "Actions for Field Guide.pdf" });

    await userEvent.click(actions);
    await userEvent.click(await body.findByRole("menuitem", { name: "Rename PDF…" }));
    const rename = within(await body.findByRole("dialog", { name: "Rename PDF" }));
    const renameButton = rename.getByRole("button", { name: "Rename" });
    await userEvent.click(renameButton);
    await expect(renameButton).toBeDisabled();
    const overlay = document.querySelector<HTMLElement>("[data-dialog-overlay]");

    if (!overlay) throw new Error("PDF rename overlay missing");

    await userEvent.click(overlay);
    await expect(body.getByRole("dialog", { name: "Rename PDF" })).toHaveAttribute(
      "data-state",
      "open",
    );
    await userEvent.keyboard("{Escape}");
    await expect(body.getByRole("dialog", { name: "Rename PDF" })).toHaveAttribute(
      "data-state",
      "open",
    );
    renaming.fail("Could not rename PDF.");
    await expect(await rename.findByRole("alert")).toHaveTextContent("Could not rename PDF.");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("dialog", { name: "Rename PDF" })).toBeNull());

    await userEvent.click(actions);
    await userEvent.click(await body.findByRole("menuitem", { name: "Delete…" }));
    const deletion = within(await body.findByRole("alertdialog", { name: "Delete PDF?" }));
    const deleteButton = deletion.getByRole("button", { name: "Move to Trash" });
    await userEvent.click(deleteButton);
    await expect(deleteButton).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(body.getByRole("alertdialog", { name: "Delete PDF?" })).toHaveAttribute(
      "data-state",
      "open",
    );
    deleting.fail("Could not delete PDF.");
    await expect(await deletion.findByRole("alert")).toHaveTextContent("Could not delete PDF.");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(body.queryByRole("alertdialog", { name: "Delete PDF?" })).toBeNull(),
    );
  },
};
