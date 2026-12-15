import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { defaultCreateDirectories, workspaceHandle } from "../../workspace/campaign-workspace";
import { pdfFilename, type CampaignPdfStore } from "../../workspace/campaign-pdf-store";
import { writingPdfs } from "./writing-pdfs.svelte";

it("reports when switching campaigns interrupts a PDF operation during catalog refresh", async () => {
  const workspace = v.parse(workspaceHandle, "12827043-4dd0-4b6a-9c2c-a57d05cd19d7");
  const name = v.parse(pdfFilename, "Relay.pdf");

  const campaign = {
    workspace,
    notes: [],
    pdfs: [{ name }],
    createDirectories: defaultCreateDirectories,
  };

  const deletePdf = vi
    .fn<CampaignPdfStore["deletePdf"]>()
    .mockResolvedValue(
      Result.fail({ kind: "unconfirmed", message: "Prep Vibe couldn’t confirm the PDF change." }),
    );

  let finishRefresh = () => {};

  const listed = new Promise<Awaited<ReturnType<CampaignPdfStore["listPdfs"]>>>((resolve) => {
    finishRefresh = () => resolve(Result.succeed(campaign.pdfs));
  });

  const listPdfs = vi
    .fn<CampaignPdfStore["listPdfs"]>()
    .mockResolvedValueOnce(
      Result.fail({ kind: "read-failed", message: "PDF catalog unavailable." }),
    )
    .mockReturnValueOnce(listed);

  const store = { ...glassStationWorkspace(), deletePdf, listPdfs };
  let changing = false;

  const pdfs = writingPdfs({
    campaign: () => campaign,
    store: () => store,
    changing: () => changing,
    apply: vi.fn(),
    refresh: vi.fn(),
    open: vi.fn(),
    captureOpen: () => () => true,
  });

  const action = { kind: "delete", target: { workspace, name } } as const;

  await pdfs.submit(action);
  const retry = pdfs.submit(action);
  changing = true;
  finishRefresh();

  expect(await retry).toBe("The campaign is changing. Try again after it opens.");
  expect(deletePdf).toHaveBeenCalledOnce();
});
