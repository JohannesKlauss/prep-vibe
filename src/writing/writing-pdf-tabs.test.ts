import * as v from "valibot";
import { expect, it, vi } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../workspace/campaign-workspace";
import { pdfFilename } from "../workspace/campaign-pdf-store";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import type { EditingSession } from "./writing-screen-types";
import { writingPdfTabs } from "./writing-pdf-tabs";

it("uses only current campaign receipts and keeps the PDF position through rename", () => {
  const stale = v.parse(workspaceHandle, "12827043-4dd0-4b6a-9c2c-a57d05cd19d7");
  const workspace = v.parse(workspaceHandle, "1d76308d-bd1f-4879-86e2-7bf2416972c0");
  const from = v.parse(pdfFilename, "Relay.pdf");
  const to = v.parse(pdfFilename, "Glass relay.pdf");
  const path = v.parse(notePath, "Relay.md");

  const campaign = {
    workspace,
    createDirectories: defaultCreateDirectories,
    notes: [{ path, title: "Relay", properties: { type: "general" as const } }],
    pdfs: [{ name: from }, { name: to }],
  };

  const state = { campaign };
  const tabs = new TabSessions<EditingSession>();
  const focusAfterRemoval = vi.fn();
  const actions = writingPdfTabs({ state, tabs, focusAfterRemoval });
  tabs.commit(tabs.planOpenNote(path, "append"));
  tabs.commit(tabs.planOpen({ kind: "pdf", name: to }, "append"));
  tabs.commit(tabs.planOpen({ kind: "pdf", name: from }, "append"));
  const active = tabs.active;
  expect.assert(active);
  tabs.setPdfPosition(active, { page: 6, zoom: 1.25 });

  actions.applyPdfChange({ kind: "renamed", workspace: stale, move: { from, to } });
  actions.refreshPdfs(stale, []);
  expect(state.campaign).toBe(campaign);
  expect(tabs.active).toBe(active);

  actions.applyPdfChange({ kind: "renamed", workspace, move: { from, to } });
  expect(state.campaign.pdfs).toEqual([{ name: to }]);
  expect(tabs.tabs.map(({ document }) => document)).toEqual([
    { kind: "note", path },
    { kind: "pdf", name: to },
  ]);
  expect(tabs.active).toEqual({ id: active.id, document: { kind: "pdf", name: to } });
  expect(tabs.pdfPosition).toEqual({ page: 6, zoom: 1.25 });

  actions.applyPdfChange({ kind: "deleted", workspace, name: to });
  expect(state.campaign.pdfs).toEqual([]);
  expect(tabs.active?.document).toEqual({ kind: "note", path });
  expect(focusAfterRemoval).toHaveBeenCalledOnce();
});
