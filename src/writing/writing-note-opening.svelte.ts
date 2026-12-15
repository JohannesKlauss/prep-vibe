import { Result } from "@praha/byethrow";
import type { WritingScreenState } from "./writing-screen-state.svelte";
import type { TabSettlementError } from "./writing-tabs";
import { writingNoteParent } from "../campaign/note-parents/writing-note-parent.svelte";
import { notePropertiesFromSnapshot, type NoteProperties } from "../campaign/notes/note-properties";
import { embedWorkspace } from "../authoring/embeds/embed-workspace";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import type { NavigationError } from "./navigation/go-command";
import type { SourceTarget } from "../authoring/note-links/source-target";
import type { SourceFocusOutcome } from "./navigation/source-focus";
import { GoNavigation } from "./navigation/go-navigation";
import { NoteDraft, type DraftStatus } from "../drafts/draft";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import {
  loadNoteSelection,
  planNoteSelection,
  type SelectionAvailability,
} from "./note-tabs/note-selection";
import {
  noteTabPath,
  type DocumentTab,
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
  type WorkspaceError,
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
    | "noteError"
    | "blockedMessage"
    | "createError"
    | "tabFailure"
    | "noteRequest"
    | "noteTransitions"
  >;
  readonly workspace: CampaignWorkspace;
  readonly handleSaveStatus: (path: NotePath, opened: EditingSession, status: DraftStatus) => void;
  readonly canNavigate: () => boolean;
  readonly settleTab: (
    tab: DocumentTab,
    retry: () => void,
    retrySave: boolean,
    sourceRequest?: number,
  ) => Result.ResultAsync<void, TabSettlementError>;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly session: EditingSession | undefined;
  readonly focusNote: () => Promise<void>;
  readonly focusSource: (target: SourceTarget, requestId: number) => Promise<SourceFocusOutcome>;
  readonly search: ReturnType<typeof writingSearch<EditingSession>>;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly activeTab: DocumentTab | undefined;
  readonly focusActiveTab: (focus?: boolean) => Promise<void>;
  readonly overlayVisible: boolean;
  readonly activateNoteTab: (tab: TabId) => void;
  readonly recoverUnavailableTab: (tab: DocumentTab, focus: boolean) => Promise<void>;
  readonly errorMessage: (error: NavigationError) => string;
  readonly rail: ReturnType<typeof writingRail>;
  readonly flushBeforeLeaving: () => Promise<boolean>;
  readonly closeRail: () => void;
  readonly parentChooser: ReturnType<typeof writingNoteParent>;
  readonly tabs: readonly DocumentTab[];
};

export function writingNoteOpening(host: WritingNoteOpeningHost) {
  function showNote(transition: TabTransition, opened?: EditingSession) {
    if (!host.tabSessions.commit(transition, opened)) {
      return false;
    }

    if (opened) {
      host.reconcileProperties(opened.snapshot.path, notePropertiesFromSnapshot(opened.snapshot));
      host.parentChooser.edits.releaseReopenedConflict(opened.snapshot.path);
    }

    host.embeds.refresh();
    host.state.noteError = "";
    host.state.blockedMessage = "";
    host.state.createError = "";
    host.state.tabFailure = undefined;

    return true;
  }

  function mountSnapshot(opened: Snapshot, transition: TabTransition, warning = "") {
    if (!host.state.campaign) {
      return false;
    }

    const view = $state<SessionPresentation>({
      reading: undefined,
      status: { kind: "ready" },
      recoveryWarning: warning,
    });

    let snapshot = $state.raw(opened);

    const mounted: EditingSession = {
      get snapshot() {
        return snapshot;
      },
      set snapshot(next) {
        snapshot = next;
      },
      draft: new NoteDraft(
        host.workspace,
        host.state.campaign.workspace,
        opened.path,
        opened.revision,
        (status) => host.handleSaveStatus(mounted.snapshot.path, mounted, status),
        () => (view.settlementFailed = false),
      ),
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
    const transition = host.tabSessions.planOpenNote(path, intent.mode);

    if (intent.mode === "append" && transition.retiring) {
      const retryOpen = () =>
        retryPlacement(
          intent,
          () => void placeNote(path, intent, mount, { ...placement, retry: true }),
        );

      const settled = await host.settleTab(
        transition.retiring,
        retryOpen,
        placement.retry ?? false,
        intent.source?.requestId,
      );

      if (Result.isFailure(settled)) return sourceRetirementFailure(intent, settled.error);
    }

    if (!canMountNote(intent) || !mount(transition)) return;

    return focusPlacedNote(intent, placement.focus);
  }

  function sourceRetirementFailure(
    intent: NoteIntent,
    error: TabSettlementError,
  ): SourceFocusOutcome | undefined {
    if (!intent.source || !sourceRequestCurrent(intent)) return;

    if (error !== "busy") return { kind: "failed", error };
  }

  function retryPlacement(intent: NoteIntent, retry: () => void) {
    if (!host.canNavigate() || !sourceRequestCurrent(intent)) return;

    if (!intent.source) host.state.noteRequest += 1;

    retry();
  }

  function canMountNote(intent: NoteIntent) {
    return sourceRequestCurrent(intent) && host.canLeave(host.session);
  }

  async function focusPlacedNote(intent: NoteIntent, focus: boolean) {
    if (intent.source) return host.focusSource(intent.source.target, intent.source.requestId);

    if (!focus) return;

    await host.focusNote();

    host.search.jumpTo(intent.excerpt);
  }

  function sourceRequestCurrent(intent: NoteIntent) {
    return !intent.source || intent.source.requestId === host.state.noteRequest;
  }

  function mountOpening(pending: NoteOpening, transition: TabTransition) {
    if (!mountSnapshot(pending.snapshot, transition, pending.warning)) return false;

    clearReturnFor(pending);

    return true;
  }

  function clearReturnFor(intent: NoteIntent) {
    if (intent.mode === "replace" && !intent.preserveGoReturn) host.goNavigation.clearReturn();
  }

  async function finishOpen(pending: NoteOpening) {
    return placeNote(
      pending.snapshot.path,
      pending,
      (transition) => mountOpening(pending, transition),
      { focus: (pending.focusOnOpen ?? true) && !pending.preserveRailFocus },
    );
  }

  function selectMountedTab(tab: DocumentTab, mode: OpenMode) {
    const reselecting = mode === "replace" && tab.id === host.activeTab?.id;
    const obscured = host.overlayVisible;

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
    tab?: DocumentTab;
    wasOverlay: boolean;
    excerpt?: RankedExcerpt;
    source?: NoteIntent["source"];
  };

  function selectionAvailability(selection: Selection): SelectionAvailability {
    if (selection.request !== host.state.noteRequest) return "superseded";

    return host.canNavigate() ? "current" : "blocked";
  }

  async function showSelectionError(
    error: WorkspaceError,
    selection: Selection,
  ): Promise<SourceFocusOutcome> {
    if (selection.tab && error.kind === "note-unavailable") {
      await host.recoverUnavailableTab(selection.tab, selection.focus);

      return { kind: "failed", error };
    }

    host.state.noteError = host.errorMessage(error);

    if (selection.wasOverlay) {
      host.rail.open = false;
      await host.focusNote();
    }

    return { kind: "failed", error };
  }

  async function showSelectedDraft(opened: DraftOpen | undefined, selection: Selection) {
    const { mode, path, tab, wasOverlay, focus } = selection;

    if (wasOverlay) host.rail.open = false;

    host.state.noteError = "";
    host.state.blockedMessage = "";

    const intent: NoteIntent = {
      mode,
      preserveGoReturn: !!tab,
      excerpt: selection.excerpt,
      source: selection.source,
    };

    if (opened) {
      return finishOpen({
        ...intent,
        snapshot: opened.snapshot,
        preserveRailFocus: mode === "replace" && !wasOverlay && !tab,
        focusOnOpen: focus,
      });
    }

    return showSelectedSession(path, intent);
  }

  async function showSelectedSession(path: NotePath, intent: NoteIntent) {
    return placeNote(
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

  function canOpenSelection(path: NotePath, mounted: boolean) {
    return (
      host.canNavigate() &&
      host.parentChooser.canOpenNote(path, mounted) &&
      host.canLeave(host.session)
    );
  }

  type OpenSelection = {
    mode: OpenMode;
    focus: boolean;
    excerpt?: RankedExcerpt;
    target?: SourceTarget;
  };

  async function openSelection(path: NotePath, options: OpenSelection) {
    const campaign = host.state.campaign;
    const mounted = !!host.tabSessions.find(path);

    if (!campaign || !canOpenSelection(path, mounted)) return;

    const { mode, focus, excerpt, target } = options;
    const tab = host.tabs.find((item) => noteTabPath(item) === path);

    const tabToActivate = excerpt || target ? undefined : tab;

    if (tabToActivate && mounted) {
      selectMountedTab(tabToActivate, mode);

      return;
    }

    host.state.tabFailure = undefined;
    host.state.noteTransitions += 1;

    const request = ++host.state.noteRequest;

    const selection: Selection = {
      request,
      path,
      mode,
      focus,
      tab,
      wasOverlay: host.overlayVisible,
      excerpt,
      source: target && { target, requestId: request },
    };

    try {
      return await loadSelection(campaign, selection);
    } finally {
      host.state.noteTransitions -= 1;
    }
  }

  async function openNote(
    path: NotePath,
    mode: OpenMode = "replace",
    focus = true,
    excerpt?: RankedExcerpt,
  ) {
    await openSelection(path, { mode, focus, excerpt });
  }

  async function openEmbedSource(target: SourceTarget): Promise<SourceFocusOutcome> {
    return (
      (await openSelection(target.path, { mode: "append", focus: true, target })) ?? {
        kind: "superseded",
      }
    );
  }

  return { openNote, openEmbedSource, showNote, finishOpen, mountSnapshot };
}
