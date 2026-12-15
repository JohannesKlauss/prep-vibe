import type { Campaign, WorkspaceHandle } from "../workspace/campaign-workspace";
import type { PdfChange, PdfEntry, PdfFilename } from "../workspace/campaign-pdf-store";
import type { TabSessions } from "./note-tabs/note-tabs.svelte";
import type { TabId } from "./note-tabs/tab-transitions";
import type { WritingScreenState } from "./writing-screen-state.svelte";
import type { EditingSession } from "./writing-screen-types";

type PdfTabsHost = {
  state: Pick<WritingScreenState, "campaign">;
  tabs: TabSessions<EditingSession>;
  focusAfterRemoval: () => void;
};

function pdfCatalogAfterChange(campaign: Campaign, change: PdfChange) {
  const { pdfs } = campaign;

  switch (change.kind) {
    case "imported":
      return { ...campaign, pdfs: addPdf(pdfs, change.name) };
    case "renamed": {
      const { from, to } = change.move;

      if (from === to) return campaign;

      return {
        ...campaign,
        pdfs: addPdf(
          pdfs.filter((entry) => entry.name !== from),
          to,
        ),
      };
    }

    case "deleted":
      return { ...campaign, pdfs: pdfs.filter(({ name }) => name !== change.name) };
  }
}

function addPdf(pdfs: readonly PdfEntry[], name: PdfFilename) {
  return pdfs.some((entry) => entry.name === name) ? pdfs : [...pdfs, { name }];
}

export function writingPdfTabs({ state, tabs, focusAfterRemoval }: PdfTabsHost) {
  function restoreFocusAfterRemoval(previous: TabId | undefined) {
    if (previous && previous !== tabs.active?.id) focusAfterRemoval();
  }

  function applyPdfChange(change: PdfChange) {
    const campaign = state.campaign;

    if (!campaign || campaign.workspace !== change.workspace) return;

    state.campaign = pdfCatalogAfterChange(campaign, change);

    if (change.kind === "renamed") tabs.rekeyPdf(change.move);

    if (change.kind === "deleted") {
      const previous = tabs.active?.id;
      tabs.removePdf(change.name);
      restoreFocusAfterRemoval(previous);
    }
  }

  function refreshPdfs(workspace: WorkspaceHandle, pdfs: readonly PdfEntry[]) {
    const campaign = state.campaign;

    if (!campaign || campaign.workspace !== workspace) return;

    state.campaign = { ...campaign, pdfs };
    const previous = tabs.active?.id;
    const available = new Set(pdfs.map(({ name }) => name));

    for (const { document } of tabs.tabs) {
      if (document.kind === "pdf" && !available.has(document.name)) {
        tabs.removePdf(document.name);
      }
    }

    restoreFocusAfterRemoval(previous);
  }

  return { applyPdfChange, refreshPdfs };
}
