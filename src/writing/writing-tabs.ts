import { Result } from "@praha/byethrow";
import type { WritingScreenState } from "./writing-screen-state.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import {
  noteTabPath,
  type DocumentTab,
  type OpenMode,
  type TabId,
  type TabTransition,
} from "./note-tabs/tab-transitions";
import { type NotePath, type WorkspaceError } from "../workspace/campaign-workspace";
import type { PdfFilename } from "../workspace/campaign-pdf-store";

import { writingRail } from "../campaign/rail/writing-rail.svelte";

import type { EditingSession } from "./writing-screen-types";

export type TabSettlementError = WorkspaceError | "busy";

export type WritingTabsHost = {
  readonly tabSessions: TabSessions<EditingSession>;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly state: Pick<
    WritingScreenState,
    "campaign" | "settlingSession" | "tabFailure" | "noteRequest"
  >;
  readonly canNavigate: () => boolean;
  readonly session: EditingSession | undefined;
  readonly activeTab: DocumentTab | undefined;
  readonly compact: boolean;
  readonly rail: ReturnType<typeof writingRail>;
  readonly tabs: readonly DocumentTab[];
  readonly focusNote: () => Promise<void>;
  readonly openNote: (
    path: NotePath,
    mode?: OpenMode,
    focus?: boolean,
    excerpt?: RankedExcerpt,
  ) => Promise<void>;
  readonly overlayVisible: boolean;
  readonly showNote: (transition: TabTransition, opened?: EditingSession) => boolean;
};

export function writingTabs(host: WritingTabsHost) {
  async function settleTab(
    tab: DocumentTab,
    retry: () => void,
    retrySave: boolean,
    sourceRequest?: number,
  ): Result.ResultAsync<void, TabSettlementError> {
    const path = noteTabPath(tab);

    if (!path) return Result.succeed(undefined);

    const opened = host.tabSessions.find(path);

    if (!host.canLeave(opened)) {
      return Result.fail("busy");
    }

    if (!opened) {
      return Result.succeed(undefined);
    }

    host.state.settlingSession = opened;

    try {
      const settled = await opened.draft.saveOrRecoverResult(retrySave);

      if (Result.isFailure(settled)) {
        opened.view.settlementFailed = true;
        reportTabFailure(path, retry, sourceRequest);
      }

      return settled;
    } finally {
      host.state.settlingSession = undefined;
    }
  }

  function reportTabFailure(path: NotePath, retry: () => void, sourceRequest?: number) {
    if (sourceRequest !== undefined && sourceRequest !== host.state.noteRequest) return;

    host.state.tabFailure = { path, retry, sourceRequest };
  }

  function canChangeTab() {
    return host.canNavigate() && host.canLeave(host.session);
  }

  async function closeNoteTab(id: TabId, retry = false) {
    const transition = host.tabSessions.planClose(id);

    if (!transition || !canChangeTab()) {
      return;
    }

    host.state.noteRequest += 1;
    host.state.tabFailure = undefined;
    const wasActive = host.activeTab?.id === id;

    if (
      Result.isFailure(
        await settleTab(transition.retiring, () => void closeNoteTab(id, true), retry),
      )
    ) {
      return;
    }

    if (!host.tabSessions.commit(transition)) return;

    if (wasActive) showAfterClosingActiveTab();

    await focusActiveTab();
  }

  function showAfterClosingActiveTab() {
    if (!host.activeTab && !host.compact) host.rail.open = true;
  }

  function activateNoteTab(tab: TabId) {
    const opened = host.tabs.find((item) => item.id === tab);

    if (!opened || !canChangeTab()) {
      return;
    }

    const path = noteTabPath(opened);

    if (path && !host.tabSessions.find(path)) {
      void host.openNote(path);

      return;
    }

    host.state.noteRequest += 1;
    host.state.tabFailure = undefined;

    if (host.overlayVisible) {
      host.rail.open = false;
    }

    host.showNote(host.tabSessions.planOpen(opened.document, "replace"));
    void host.focusNote();
  }

  function pdfOpenIsCurrent() {
    const workspace = host.state.campaign?.workspace;
    const request = host.state.noteRequest;

    return () => workspace === host.state.campaign?.workspace && request === host.state.noteRequest;
  }

  async function openPdf(name: PdfFilename, retry = false) {
    if (!canOpenPdf(name)) return;

    const request = ++host.state.noteRequest;
    host.state.tabFailure = undefined;
    const isCurrent = pdfOpenIsCurrent();
    const transition = host.tabSessions.planOpen({ kind: "pdf", name }, "append");

    if (transition.retiring) {
      const settled = await settleTab(
        transition.retiring,
        () => void openPdf(name, true),
        retry,
        request,
      );

      if (Result.isFailure(settled)) return;

      if (!isCurrent() || !canOpenPdf(name)) return;
    }

    if (!host.showNote(transition)) return;

    if (host.overlayVisible) host.rail.open = false;

    await host.focusNote();
  }

  function canOpenPdf(name: PdfFilename) {
    return canChangeTab() && host.state.campaign?.pdfs.some((entry) => entry.name === name);
  }

  async function focusActiveTab(focus = true) {
    const path = noteTabPath(host.activeTab);

    if (path && !host.session) {
      await host.openNote(path, "replace", focus);
    } else if (focus) {
      await host.focusNote();
    }
  }

  async function recoverUnavailableTab(tab: DocumentTab, focus: boolean) {
    const removal = host.tabSessions.planClose(tab.id);

    if (removal && host.tabSessions.commit(removal)) {
      await focusActiveTab(focus);
    }
  }

  function focusAfterPdfRemoval() {
    showAfterClosingActiveTab();

    if (canChangeTab()) void focusActiveTab();
  }

  return {
    settleTab,
    focusActiveTab,
    activateNoteTab,
    recoverUnavailableTab,
    closeNoteTab,
    openPdf,
    pdfOpenIsCurrent,
    focusAfterPdfRemoval,
  };
}
