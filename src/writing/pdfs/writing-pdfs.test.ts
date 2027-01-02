import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { defaultCreateDirectories, workspaceHandle } from "../../workspace/campaign-workspace";
import { pdfFilename, type CampaignPdfStore } from "../../workspace/campaign-pdf-store";
import { writingPdfs } from "./writing-pdfs.svelte";

it("opens the last successful PDF and reports every failed file in a batch", async () => {
  const guide = readFileSync(
    new URL("../../../test/fixtures/pdf/glass-station-field-guide.pdf", import.meta.url),
  );

  const workspace = v.parse(workspaceHandle, "12827043-4dd0-4b6a-9c2c-a57d05cd19d7");
  const campaign = { workspace, notes: [], pdfs: [], createDirectories: defaultCreateDirectories };

  await fc.assert(
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (valid) => {
      const store = glassStationWorkspace();
      const open = vi.fn();

      const pdfs = writingPdfs({
        campaign: () => campaign,
        store: () => store,
        changing: () => false,
        apply: vi.fn(),
        refresh: vi.fn(),
        open,
        captureOpen: () => () => true,
      });

      const files = valid.map((ok, index) => new File(ok ? [guide] : [], `Guide ${index}.pdf`));

      await pdfs.importFiles(files);

      const last = files.findLast((file) => file.size > 0);
      expect(open.mock.calls).toEqual(last ? [[last.name]] : []);
      const failures = files.filter((file) => file.size === 0);
      const errors = failures.map((file) => `“${file.name}”. Prep Vibe couldn’t open this PDF.`);
      expect(pdfs.notice?.message).toBe(errors.length ? errors.join(" ") : undefined);
    }),
    { examples: [[[true, true, false]]], numRuns: 20 },
  );
});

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

it("keeps the new campaign's PDF action when a previous mutation finishes reconciling", async () => {
  const firstWorkspace = v.parse(workspaceHandle, "12827043-4dd0-4b6a-9c2c-a57d05cd19d7");
  const secondWorkspace = v.parse(workspaceHandle, "1d76308d-bd1f-4879-86e2-7bf2416972c0");
  const name = v.parse(pdfFilename, "Relay.pdf");

  let campaign = {
    workspace: firstWorkspace,
    notes: [],
    pdfs: [{ name }],
    createDirectories: defaultCreateDirectories,
  };

  let markStarted = () => {};
  let finishRefresh = () => {};

  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });

  const catalog = new Promise<Awaited<ReturnType<CampaignPdfStore["listPdfs"]>>>((resolve) => {
    finishRefresh = () => resolve(Result.succeed([]));
  });

  const store: CampaignPdfStore = {
    ...glassStationWorkspace(),
    async deletePdf() {
      return Result.fail({ kind: "unconfirmed", message: "Could not confirm the deletion." });
    },
    listPdfs() {
      markStarted();

      return catalog;
    },
  };

  const pdfs = writingPdfs({
    campaign: () => campaign,
    store: () => store,
    changing: () => false,
    apply: vi.fn(),
    refresh: vi.fn(),
    open: vi.fn(),
    captureOpen: () => () => true,
  });

  pdfs.begin("delete", name);
  const deleting = pdfs.action;
  expect.assert(deleting);
  const completion = pdfs.submit(deleting);
  await started;

  campaign = { ...campaign, workspace: secondWorkspace };
  pdfs.begin("rename", name);
  finishRefresh();
  await completion;

  expect(pdfs.action).toEqual({ kind: "rename", target: { workspace: secondWorkspace, name } });
  expect(pdfs.notice).toBeUndefined();
});
