import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { notePropertiesFromSnapshot, withNoteProperties } from "../campaign/notes/note-properties";
import { Result } from "@praha/byethrow";
import { embedWorkspace } from "../authoring/embeds/embed-workspace";
import { SvelteMap } from "svelte/reactivity";
import type { NavigationError } from "./navigation/go-command";
import { GoNavigation, type GoView } from "./navigation/go-navigation";
import { TabSessions } from "./note-tabs/note-tabs.svelte";
import { noteTabPath, type DocumentTab, type TabTransition } from "./note-tabs/tab-transitions";
import {
  noteTitleFromPath,
  type RenameReceipt,
  type RenameRequest,
  type TypedCreatePlan,
  type NewNoteRequest,
  type NotePath,
  type Snapshot,
  type TypedNoteEntry,
} from "../workspace/campaign-workspace";

import { writingRail } from "../campaign/rail/writing-rail.svelte";
import type {
  CommittedRewrite,
  CompletedDeletion,
} from "../campaign/deletion/note-deletion-contract";

import type { EditingSession, Editor } from "./writing-screen-types";

export type WritingNoteMutationsHost = {
  readonly state: Pick<
    WritingScreenState,
    | "campaign"
    | "blockedMessage"
    | "noteError"
    | "createError"
    | "approvedDiscards"
    | "cleanupWarnings"
    | "opening"
    | "closing"
    | "closeBlocked"
  >;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly compact: boolean;
  readonly rail: ReturnType<typeof writingRail>;
  readonly mountSnapshot: (
    opened: Snapshot,
    transition: TabTransition,
    warning?: string,
  ) => boolean;
  readonly tabSessions: TabSessions<EditingSession>;
  readonly session: EditingSession | undefined;
  readonly errorMessage: (error: NavigationError) => string;
  readonly goView: GoView<EditingSession>;
  readonly tabs: readonly DocumentTab[];
  readonly restoration: ReturnType<typeof writingRestoration>;
  readonly editors: SvelteMap<EditingSession, Editor>;
  readonly embeds: ReturnType<typeof embedWorkspace>;
  readonly activeTab: DocumentTab | undefined;
  readonly focusActiveTab: (focus?: boolean) => Promise<void>;
};

export function writingNoteMutations(host: WritingNoteMutationsHost) {
  function showCreatedNote(created: Snapshot, request: NewNoteRequest) {
    if (!host.state.campaign) return;

    host.state.campaign = {
      ...host.state.campaign,
      notes: [
        ...host.state.campaign.notes,
        { path: created.path, title: request.title, properties: { type: request.noteType } },
      ],
    };
    host.goNavigation.clearReturn();
    host.state.noteError = "";
    host.state.blockedMessage = "";

    if (host.compact) host.rail.open = false;

    host.mountSnapshot(created, host.tabSessions.planOpenNote(created.path, "replace"));
  }

  function creationBlocked() {
    const { opening, closing, closeBlocked } = host.state;
    const transitioning = opening || closing;
    const resolvingDraft = closeBlocked;

    return transitioning || resolvingDraft;
  }

  async function onCreateLinkedNote(plan: TypedCreatePlan) {
    const opened = host.session;
    const campaign = host.state.campaign;

    if (!opened || !campaign) return;

    if (creationBlocked()) return;
    host.state.createError = "";
    const result = await opened.draft.createAndLink(plan);

    if (Result.isFailure(result)) {
      host.state.createError = host.errorMessage(result.error);

      return;
    }

    const current = host.state.campaign;

    if (current?.workspace !== campaign.workspace) return;

    const updated = {
      ...current,
      notes: [
        ...current.notes,
        { path: result.value.path, title: plan.title, properties: { type: plan.noteType } },
      ],
    };

    host.state.campaign = updated;
    host.state.blockedMessage = "";
    opened.view.recoveryWarning = "";
    host.state.cleanupWarnings.delete(opened.snapshot.path);

    return { plan, context: { campaign: updated, path: opened.snapshot.path } };
  }

  function discardConflictSession(path: NotePath, opened?: EditingSession) {
    if (opened && host.goView.parkedSessions.includes(opened)) host.goNavigation.clearReturn();

    host.tabSessions.forgetSession(path);
  }

  function removeDeletedNote(path: NotePath) {
    if (!host.state.campaign) return;

    host.state.campaign = {
      ...host.state.campaign,
      notes: host.state.campaign.notes.filter((note) => note.path !== path),
    };
    const tab = host.tabs.find((item) => noteTabPath(item) === path);
    const removal = tab && host.tabSessions.planClose(tab.id);

    if (removal) host.tabSessions.commit(removal);
  }

  function draftSource(path: NotePath) {
    const opened = host.tabSessions.find(path);

    if (!opened) return;

    const { draft } = opened;

    if (!draft.hasPendingEdits) return;

    const source = host.editors.get(opened)?.readDraftSource();

    return source && { draft, markdownLf: source.markdownLf, lineEndings: source.lineEndings };
  }

  function applyRewrite(rewrite: CommittedRewrite) {
    const { snapshot, recoveryWarning } = rewrite;

    host.state.campaign = withNoteProperties(
      host.state.campaign,
      snapshot.path,
      notePropertiesFromSnapshot(snapshot),
    );

    if (recoveryWarning) host.state.cleanupWarnings.set(snapshot.path, recoveryWarning);
    else host.state.cleanupWarnings.delete(snapshot.path);

    const opened = host.tabSessions.find(snapshot.path);

    if (!opened) return;

    opened.view.recoveryWarning = "";
    opened.snapshot = snapshot;
    opened.draft.accept(snapshot.revision);
    const editor = host.editors.get(opened);
    editor?.applyCommittedRewrite(rewrite);

    if (opened.view.reading && editor) opened.view.reading = editor.readDocument();
  }

  function applyDeletedNote(
    { receipt, rewrites, cleanupFailure }: CompletedDeletion,
    note: TypedNoteEntry,
  ) {
    const path = receipt.target;
    host.restoration.record(receipt, note.title);

    for (const mounted of host.editors.values()) mounted.isolateWritingGroup();

    for (const rewrite of rewrites) applyRewrite(rewrite);

    if (cleanupFailure?.kind === "unconfirmed") {
      const { attempted } = cleanupFailure;

      discardConflictSession(attempted, host.tabSessions.find(attempted));
    }

    discardConflictSession(path, host.tabSessions.find(path));
    host.state.approvedDiscards.delete(path);
    host.state.cleanupWarnings.delete(path);
    removeDeletedNote(path);
    host.embeds.refresh();

    if (host.compact) host.rail.open = false;
    else if (!host.activeTab) host.rail.open = true;
    void host.focusActiveTab();
  }

  function applyRestoredNote(target: Snapshot, title: string) {
    if (!host.state.campaign) return;

    const { path } = target;
    host.state.campaign = {
      ...host.state.campaign,
      notes: [
        ...host.state.campaign.notes,
        { path, title, properties: notePropertiesFromSnapshot(target) },
      ],
    };
    host.embeds.refresh();
  }

  function applyRenamedNote(request: RenameRequest, receipt: RenameReceipt) {
    const campaign = host.state.campaign;

    if (!campaign) return;

    const { from, to } = receipt.move;
    const moved = host.tabSessions.find(from);

    host.state.campaign = {
      ...campaign,
      notes: campaign.notes.map((note) =>
        note.path === from ? { ...note, path: to, title: noteTitleFromPath(to) } : note,
      ),
    };

    if (moved) {
      moved.snapshot = { ...moved.snapshot, path: to, revision: receipt.revision };
      moved.draft.relocate(to, receipt.revision);
      moved.view.recoveryWarning = "";
    }

    host.tabSessions.rekey(from, to);
    host.state.cleanupWarnings.delete(from);

    const edits = new Map(request.rewrites.map(({ source, edit }) => [source, edit.changes]));

    for (const { source, snapshot } of receipt.rewritten) {
      const changes = edits.get(source);

      if (changes) applyRewrite({ snapshot, changes });
    }

    host.goNavigation.relocateReturn(receipt.move);
    host.embeds.refresh();
  }

  return {
    removeDeletedNote,
    draftSource,
    discardConflictSession,
    showCreatedNote,
    applyDeletedNote,
    applyRestoredNote,
    applyRenamedNote,
    onCreateLinkedNote,
  };
}
