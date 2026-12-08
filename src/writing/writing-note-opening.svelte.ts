import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingRoomParent } from "../campaign/room-parents/writing-room-parent.svelte";
import { notePropertiesFromSnapshot, type NoteProperties } from "../campaign/notes/note-properties";
import { Result } from "@praha/byethrow";
import { embedWorkspace } from "../authoring/embeds/embed-workspace";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import type { NavigationError } from "./navigation/go-command";
import { GoNavigation } from "./navigation/go-navigation";
import { NoteDraft, type DraftStatus } from "../drafts/draft";
import { draftRecovery } from "../drafts/draft-recovery";
import { detectNoteFormat, prepareNote, type NoteFormat } from "../authoring/import/note-import";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import {
  loadNoteSelection,
  planNoteSelection,
  type SelectionAvailability,
} from "./note-tabs/note-selection";
import {
  type NoteTab,
  type OpenMode,
  type TabId,
  type TabTransition,
} from "./note-tabs/tab-transitions";
import {
  selectNote,
  type Campaign,
  type CampaignWorkspace,
  type DraftOpen,
  type NotePath,
  type Snapshot,
} from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";

import type {
  NoteIntent,
  NoteOpening,
  SessionPresentation,
  EditingSession,
} from "./writing-screen-types";

export type WritingNoteOpeningHost = {
  readonly tabSessions: TabSessions<EditingSession>;
  readonly reconcileProperties: (path: NotePath, properties: NoteProperties) => void;
  readonly embeds: ReturnType<typeof embedWorkspace>;
  readonly state: Pick<
    WritingScreenState,
    | "campaign"
    | "formatChoice"
    | "importError"
    | "noteError"
    | "blockedMessage"
    | "createError"
    | "tabFailure"
    | "noteRequest"
    | "recoveredIntent"
    | "noteTransitions"
  >;
  readonly workspace: CampaignWorkspace;
  readonly handleSaveStatus: (path: NotePath, opened: EditingSession, status: DraftStatus) => void;
  readonly canNavigate: () => boolean;
  readonly settleTab: (tab: NoteTab, retry: () => void, retrySave: boolean) => Promise<boolean>;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly session: EditingSession | undefined;
  readonly showDeferredConflict: () => void;
  readonly focusNote: () => Promise<void>;
  readonly search: ReturnType<typeof writingSearch<EditingSession>>;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly activeTab: NoteTab | undefined;
  readonly focusActiveTab: (focus?: boolean) => Promise<void>;
  readonly overlayVisible: boolean;
  readonly activateNoteTab: (tab: TabId) => void;
  readonly recoverUnavailableTab: (tab: NoteTab, focus: boolean) => Promise<void>;
  readonly errorMessage: (error: NavigationError) => string;
  readonly rail: ReturnType<typeof writingRail>;
  readonly recovery: ReturnType<typeof draftRecovery>;
  readonly flushBeforeLeaving: () => Promise<boolean>;
  readonly closeRail: () => void;
  readonly parentChooser: ReturnType<typeof writingRoomParent>;
  readonly tabs: readonly NoteTab[];
};

export function writingNoteOpening(host: WritingNoteOpeningHost) {
  function showNote(transition: TabTransition, opened?: EditingSession) {
    if (!host.tabSessions.commit(transition, opened)) {
      return false;
    }

    if (opened)
      host.reconcileProperties(opened.snapshot.path, notePropertiesFromSnapshot(opened.snapshot));
    host.embeds.refresh();
    host.state.formatChoice = undefined;
    host.state.importError = "";
    host.state.noteError = "";
    host.state.blockedMessage = "";
    host.state.createError = "";
    host.state.tabFailure = undefined;

    return true;
  }

  function mountSnapshot(
    opened: Snapshot,
    format: NoteFormat,
    transition: TabTransition,
    warning = "",
  ) {
    if (!host.state.campaign) {
      return false;
    }

    const prepared = prepareNote(opened, format);

    if (Result.isFailure(prepared)) {
      host.state.importError = prepared.error.message;

      return false;
    }

    const view = $state<SessionPresentation>({
      reading: undefined,
      status: { kind: "ready" },
      recoveryWarning: warning,
    });

    const mounted: EditingSession = {
      snapshot: prepared.value.snapshot,
      format,
      draft: new NoteDraft(
        host.workspace,
        host.state.campaign.workspace,
        opened.path,
        opened.revision,
        (status) => host.handleSaveStatus(opened.path, mounted, status),
        prepared.value.preparation,
      ),
      preparedForImport: !!prepared.value.preparation,
      importNotices: prepared.value.notices,
      view,
    };

    return showNote(transition, mounted);
  }

  async function placeNote(
    path: NotePath,
    intent: NoteIntent,
    mount: (transition: TabTransition) => boolean,
    placement: { focus: boolean; retry?: boolean },
  ) {
    const transition = host.tabSessions.planOpen(path, intent.mode);

    if (intent.mode === "append" && transition.retiring) {
      const retryOpen = () => {
        if (host.canNavigate()) {
          host.state.noteRequest += 1;
          void placeNote(path, intent, mount, { ...placement, retry: true });
        }
      };

      if (!(await host.settleTab(transition.retiring, retryOpen, placement.retry ?? false))) {
        host.state.formatChoice = undefined;

        return;
      }
    }

    if (!host.canLeave(host.session) || !mount(transition)) {
      return;
    }

    if (!placement.focus) {
      host.showDeferredConflict();

      return;
    }

    await host.focusNote();

    host.search.jumpTo(intent.excerpt);
  }

  function mountOpening(pending: NoteOpening, format: NoteFormat, transition: TabTransition) {
    if (!mountSnapshot(pending.snapshot, format, transition, pending.warning)) return false;

    clearReturnFor(pending);

    return true;
  }

  function clearReturnFor(intent: NoteIntent) {
    if (intent.mode === "replace" && !intent.preserveGoReturn) host.goNavigation.clearReturn();
  }

  async function promptForFormat(pending: NoteOpening, focus: boolean) {
    host.state.formatChoice = pending;
    host.state.importError = "";

    if (focus) await host.focusNote();
  }

  function defaultFormat(pending: NoteOpening) {
    return detectNoteFormat(pending.snapshot.markdownLf) === "marked-pfm"
      ? "pfm"
      : pending.preferredFormat;
  }

  async function finishOpen(pending: NoteOpening, format?: NoteFormat) {
    const focusOnOpen = pending.focusOnOpen ?? true;
    const chosen = format ?? defaultFormat(pending);

    if (!chosen) return promptForFormat(pending, focusOnOpen);

    const preserveRailFocus = pending.preserveRailFocus && !format;

    await placeNote(
      pending.snapshot.path,
      pending,
      (transition) => mountOpening(pending, chosen, transition),
      { focus: (focusOnOpen && !preserveRailFocus) || !!format },
    );
  }

  async function chooseFormat(format: NoteFormat) {
    if (!host.state.formatChoice || !host.canNavigate()) {
      return;
    }

    host.state.noteRequest += 1;
    await finishOpen(host.state.formatChoice, format);
  }

  function removeUnopenedTab() {
    const tab = host.activeTab;
    const pending = host.state.formatChoice;

    if (host.session || !tab) return;

    if (tab.path !== pending?.snapshot.path) return;

    const removal = host.tabSessions.planClose(tab.id);

    if (removal) host.tabSessions.commit(removal);
  }

  function dismissFormat() {
    removeUnopenedTab();
    host.state.formatChoice = undefined;
    void host.focusActiveTab();
  }

  function selectMountedTab(tab: NoteTab, mode: OpenMode) {
    const reselecting = mode === "replace" && tab.id === host.activeTab?.id;
    const obscured = Boolean(host.overlayVisible || host.state.formatChoice);

    if (reselecting && !obscured) {
      host.state.noteRequest += 1;
      host.state.noteError = "";
    } else {
      host.activateNoteTab(tab.id);
    }
  }

  type Selection = {
    request: number;
    path: NotePath;
    mode: OpenMode;
    focus: boolean;
    tab?: NoteTab;
    wasOverlay: boolean;
    excerpt?: RankedExcerpt;
  };

  function selectionAvailability(selection: Selection): SelectionAvailability {
    if (selection.request !== host.state.noteRequest) return "superseded";

    return host.canNavigate() ? "current" : "blocked";
  }

  async function showSelectionError(error: NavigationError, selection: Selection) {
    if (selection.tab && error.kind === "note-unavailable") {
      await host.recoverUnavailableTab(selection.tab, selection.focus);

      return;
    }

    host.state.noteError = host.errorMessage(error);

    if (selection.wasOverlay) {
      host.rail.open = false;
      await host.focusNote();
    }
  }

  async function showSelectedDraft(opened: DraftOpen | undefined, selection: Selection) {
    const { mode, path, tab, wasOverlay, focus } = selection;

    if (wasOverlay) host.rail.open = false;

    host.state.noteError = "";
    host.state.blockedMessage = "";

    const intent: NoteIntent = {
      mode,
      preserveGoReturn: !!tab,
      preferredFormat: tab?.format,
      excerpt: selection.excerpt,
    };

    if (opened?.kind === "needs-review") {
      host.state.formatChoice = undefined;
      host.state.recoveredIntent = intent;
      host.recovery.openRecovered(opened.conflict);
    } else if (opened) {
      await finishOpen({
        ...intent,
        snapshot: opened.snapshot,
        preserveRailFocus: mode === "replace" && !wasOverlay && !tab,
        focusOnOpen: focus,
      });
    } else {
      await showSelectedSession(path, intent);
    }
  }

  async function showSelectedSession(path: NotePath, intent: NoteIntent) {
    await placeNote(
      path,
      intent,
      (transition) => {
        if (!showNote(transition)) return false;

        clearReturnFor(intent);

        return true;
      },
      { focus: true },
    );
  }

  function loadSelection(currentCampaign: Campaign, selection: Selection) {
    const { path, mode, tab, wasOverlay } = selection;
    const plan = planNoteSelection(mode, !!tab, !!host.tabSessions.find(path));

    return loadNoteSelection(plan, {
      availability: () => selectionAvailability(selection),
      canLeave: () => host.canLeave(host.session),
      read: () =>
        host.embeds.afterAnchor(path, () => selectNote(host.workspace, currentCampaign, path)),
      flush: host.flushBeforeLeaving,
      blocked: () => {
        if (wasOverlay) host.closeRail();
      },
      report: (error) => showSelectionError(error, selection),
      show: (opened) => showSelectedDraft(opened, selection),
    });
  }

  async function openNote(
    path: NotePath,
    mode: OpenMode = "replace",
    focus = true,
    excerpt?: RankedExcerpt,
  ) {
    if (!host.state.campaign || !host.canNavigate()) return;

    const mounted = host.tabSessions.find(path);

    if (!host.parentChooser.canOpenNote(path, !!mounted)) return;

    if (!host.canLeave(host.session)) return;

    const tab = host.tabs.find((item) => item.path === path);

    const tabToActivate = excerpt ? undefined : tab;

    if (tabToActivate && mounted) {
      selectMountedTab(tabToActivate, mode);

      return;
    }

    host.state.tabFailure = undefined;
    host.state.noteTransitions += 1;

    const selection = {
      request: ++host.state.noteRequest,
      path,
      mode,
      focus,
      tab,
      wasOverlay: host.overlayVisible,
      excerpt,
    };

    try {
      await loadSelection(host.state.campaign, selection);
    } finally {
      host.state.noteTransitions -= 1;
    }
  }

  return { openNote, showNote, finishOpen, dismissFormat, mountSnapshot, chooseFormat };
}
