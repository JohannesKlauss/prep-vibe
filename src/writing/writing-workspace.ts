import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { writingRoomParent } from "../campaign/room-parents/writing-room-parent.svelte";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import { tick } from "svelte";
import type { NavigationError } from "./navigation/go-command";
import { GoNavigation } from "./navigation/go-navigation";
import { firstBlockedDraft, type DraftTarget } from "../drafts/draft";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import { type NoteTab, type TabId, type TabLayout } from "./note-tabs/tab-transitions";
import { readTabLayout } from "./note-tabs/tab-layout";
import {
  chooseCampaign,
  restoreLastCampaign,
  type Campaign,
  type CampaignWorkspace,
} from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";

import type { EditingSession, WritingScreenProps } from "./writing-screen-types";

export type WritingWorkspaceHost = {
  readonly search: ReturnType<typeof writingSearch<EditingSession>>;
  readonly state: Pick<
    WritingScreenState,
    | "campaign"
    | "noteRequest"
    | "updateBlockedPath"
    | "tabFailure"
    | "recoveredIntent"
    | "formatChoice"
    | "importError"
    | "createError"
    | "noteError"
    | "blockedMessage"
    | "folderError"
    | "opening"
    | "changingCampaign"
    | "approvedDiscards"
    | "closeBlocked"
    | "exitBlocked"
    | "review"
    | "closing"
    | "exiting"
  >;
  readonly restoration: ReturnType<typeof writingRestoration>;
  readonly initialTabLayout: TabLayout | undefined;
  readonly tabSessions: TabSessions<EditingSession>;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly parentChooser: ReturnType<typeof writingRoomParent>;
  readonly parentEdits: ReturnType<typeof writingRoomParent>["edits"];
  readonly rail: ReturnType<typeof writingRail>;
  readonly workspace: CampaignWorkspace;
  readonly errorMessage: (error: NavigationError) => string;
  readonly activeTab: NoteTab | undefined;
  readonly focusActiveTab: (focus?: boolean) => Promise<void>;
  readonly changingWorkspaceBlocked: boolean;
  readonly reviewingDraft: boolean;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly session: EditingSession | undefined;
  readonly draftsToSettle: () => Iterable<DraftTarget>;
  readonly overlayVisible: boolean;
  readonly closeRail: () => void;
  readonly showDeferredConflict: () => void;
  readonly tabs: readonly NoteTab[];
  readonly activateNoteTab: (tab: TabId) => void;
  readonly focusNote: () => Promise<void>;
  readonly choosing: boolean;
  readonly requestExit: WritingScreenProps["requestExit"];
  readonly retainedReturnText: string;
};

export function writingWorkspace(host: WritingWorkspaceHost) {
  function setCampaign(opened: Campaign) {
    host.search.close();
    host.state.noteRequest += 1;
    host.state.campaign = opened;
    host.restoration.reset();

    const startingTabs =
      host.initialTabLayout ?? (opened.key ? readTabLayout(opened.key) : undefined);

    host.tabSessions.reset(startingTabs, opened.notes);
    host.state.updateBlockedPath = undefined;
    host.goNavigation.clearReturn();
    host.state.tabFailure = undefined;
    host.state.recoveredIntent = undefined;
    host.state.formatChoice = undefined;
    host.state.importError = "";
    host.state.createError = "";
    host.state.noteError = "";
    host.state.blockedMessage = "";
    host.parentChooser.close(false);
    host.parentEdits.reset();
    host.rail.reset();
  }

  async function restore() {
    const outcome = await restoreLastCampaign(host.workspace);

    if (Result.isFailure(outcome)) {
      host.state.folderError = host.errorMessage(outcome.error);
    } else if (Option.isSome(outcome.value)) {
      setCampaign(outcome.value.value);
    }

    host.state.opening = false;

    if (host.activeTab) {
      await host.focusActiveTab(host.initialTabLayout === undefined);
    }
  }

  function canOpenFolder() {
    const busy = host.changingWorkspaceBlocked || host.reviewingDraft;

    return !busy && host.canLeave(host.session);
  }

  async function settleFolderChange(retry: boolean) {
    const blocked = await firstBlockedDraft(host.draftsToSettle(), (draft) =>
      draft.saveOrRecover(retry),
    );

    host.state.tabFailure = blocked
      ? { path: blocked.path, retry: () => void openFolder(true) }
      : undefined;

    return !blocked;
  }

  function finishFolderChange() {
    host.state.changingCampaign = false;
    host.state.opening = false;
  }

  async function showFolderOutcome(
    outcome: Awaited<ReturnType<typeof chooseCampaign>>,
    focused: Element | null,
  ) {
    if (Result.isSuccess(outcome) && Option.isSome(outcome.value)) {
      host.state.folderError = "";
      setCampaign(outcome.value.value);
      await host.focusActiveTab();

      return;
    }

    if (Result.isFailure(outcome)) {
      host.state.folderError = host.errorMessage(outcome.error);

      if (host.overlayVisible) {
        host.closeRail();
        host.showDeferredConflict();

        return;
      }
    }

    await tick();
    host.showDeferredConflict();
    restoreFolderFocus(focused);
  }

  function restoreFolderFocus(focused: Element | null) {
    if (host.state.review || !(focused instanceof HTMLElement)) return;

    if (focused.isConnected) focused.focus({ preventScroll: true });
  }

  async function openFolder(retry = false) {
    if (!canOpenFolder()) return;

    host.parentChooser.close(false);
    const focused = document.activeElement;
    host.state.opening = true;
    host.state.changingCampaign = true;
    host.state.noteRequest += 1;

    if (!(await settleFolderChange(retry))) {
      finishFolderChange();

      if (host.overlayVisible) host.closeRail();

      return;
    }

    const outcome = await chooseCampaign(host.workspace);
    finishFolderChange();
    await showFolderOutcome(outcome, focused);
  }

  function keepEditing() {
    host.state.approvedDiscards.clear();
    host.state.closeBlocked = false;
    const blockedTab = host.tabs.find((tab) => tab.path === host.state.exitBlocked?.path);

    if (blockedTab) {
      host.activateNoteTab(blockedTab.id);
    } else {
      void host.focusNote();
    }
  }

  function canRequestExit(discard: boolean) {
    const decisionPending = host.state.closeBlocked && !discard;
    const busy = host.changingWorkspaceBlocked || host.choosing;

    return !busy && !decisionPending;
  }

  function exitDiscards() {
    const handle = host.state.campaign?.workspace;

    if (handle && host.state.approvedDiscards.size) {
      return Array.from(host.state.approvedDiscards, (path) => ({ workspace: handle, path }));
    }
  }

  function approveBlockedDiscard() {
    if (host.state.exitBlocked) host.state.approvedDiscards.add(host.state.exitBlocked.path);
  }

  function runExit(requestExit: NonNullable<WritingScreenProps["requestExit"]>) {
    const discards = exitDiscards();

    return discards ? requestExit(discards) : requestExit();
  }

  async function closeApp(discard = false) {
    const requestExit = host.requestExit;

    if (!requestExit || !canRequestExit(discard)) return;

    if (host.retainedReturnText) {
      host.state.blockedMessage = "Copy or dismiss the retained typing before closing.";

      return;
    }

    if (!discard && !host.canLeave(host.session)) {
      return;
    }

    host.parentChooser.close(false);
    host.state.closing = true;
    host.state.exiting = true;
    host.state.noteRequest += 1;

    try {
      if (discard) approveBlockedDiscard();

      const blocked = await firstBlockedDraft(
        host.draftsToSettle(),
        (draft) => draft.saveOrRecover(),
        host.state.approvedDiscards,
      );

      if (blocked) {
        host.state.exitBlocked = blocked;
        host.state.closeBlocked = true;

        return;
      }

      await runExit(requestExit);
    } finally {
      host.state.exiting = false;
      host.state.closing = false;
    }
  }

  return { openFolder, closeApp, restore, keepEditing };
}
