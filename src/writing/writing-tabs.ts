import { Result } from "@praha/byethrow";
import type { WritingScreenState } from "./writing-screen-state.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import {
  type NoteTab,
  type OpenMode,
  type TabId,
  type TabTransition,
} from "./note-tabs/tab-transitions";
import { type NotePath, type WorkspaceError } from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";

import type { EditingSession } from "./writing-screen-types";

export type TabSettlementError = WorkspaceError | "busy";

export type WritingTabsHost = {
  readonly tabSessions: TabSessions<EditingSession>;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly state: Pick<WritingScreenState, "settlingSession" | "tabFailure" | "noteRequest">;
  readonly canNavigate: () => boolean;
  readonly session: EditingSession | undefined;
  readonly activeTab: NoteTab | undefined;
  readonly compact: boolean;
  readonly rail: ReturnType<typeof writingRail>;
  readonly tabs: readonly NoteTab[];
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
    tab: NoteTab,
    retry: () => void,
    retrySave: boolean,
    sourceRequest?: number,
  ): Result.ResultAsync<void, TabSettlementError> {
    const opened = host.tabSessions.find(tab.path);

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
        reportTabFailure(tab.path, retry, sourceRequest);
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

    if (!host.tabSessions.find(opened.path)) {
      void host.openNote(opened.path);

      return;
    }

    host.state.noteRequest += 1;
    host.state.tabFailure = undefined;

    if (host.overlayVisible) {
      host.rail.open = false;
    }

    host.showNote(host.tabSessions.planOpen(opened.path, "replace"));
    void host.focusNote();
  }

  function needsOpening() {
    return !host.session;
  }

  async function focusActiveTab(focus = true) {
    if (host.activeTab && needsOpening()) {
      await host.openNote(host.activeTab.path, "replace", focus);
    } else if (focus) {
      await host.focusNote();
    }
  }

  async function recoverUnavailableTab(tab: NoteTab, focus: boolean) {
    const removal = host.tabSessions.planClose(tab.id);

    if (removal && host.tabSessions.commit(removal)) {
      await focusActiveTab(focus);
    }
  }

  return { settleTab, focusActiveTab, activateNoteTab, recoverUnavailableTab, closeNoteTab };
}
