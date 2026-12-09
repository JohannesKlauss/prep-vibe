import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingNewNote } from "../campaign/creation/writing-new-note.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { writingReading } from "./reader/writing-reading";
import { writingRoomParent } from "../campaign/room-parents/writing-room-parent.svelte";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import { GoNavigation, keyboardGoCommand } from "./navigation/go-navigation";
import type { EditorMenuAction } from "./editor/editor-menu";
import { type NoteTab, type OpenMode, type TabId } from "./note-tabs/tab-transitions";
import { type NotePath } from "../workspace/campaign-workspace";
import { sourceTargetFromLink, type SourceTarget } from "../authoring/note-links/source-target";
import type { SourceFocusOutcome } from "./navigation/source-focus";

import { commandOnly, handleWritingShortcut, undoShortcut } from "./writing-shortcuts";

import type { EditingSession, Editor } from "./writing-screen-types";

export type WritingInputHost = {
  readonly hasNativeGo: boolean;
  readonly canNavigate: () => boolean;
  readonly canLeave: (opened: EditingSession | undefined) => boolean;
  readonly session: EditingSession | undefined;
  readonly state: Pick<WritingScreenState, "campaign" | "commandHeld" | "closing">;
  readonly openNote: (
    path: NotePath,
    mode?: OpenMode,
    focus?: boolean,
    excerpt?: RankedExcerpt,
  ) => Promise<void>;
  readonly openEmbedSource: (target: SourceTarget) => Promise<SourceFocusOutcome>;
  readonly search: ReturnType<typeof writingSearch<EditingSession>>;
  readonly isMac: boolean;
  readonly editor: Editor | undefined;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly tabs: readonly NoteTab[];
  readonly activeTab: NoteTab | undefined;
  readonly activateNoteTab: (tab: TabId) => void;
  readonly closeNoteTab: (id: TabId, retry?: boolean) => Promise<void>;
  readonly overlayVisible: boolean;
  readonly newNote: ReturnType<typeof writingNewNote>;
  readonly closeRail: () => void;
  readonly reading: ReturnType<typeof writingReading<EditingSession>>;
  readonly noteMutationActive: boolean;
  readonly parentChooser: ReturnType<typeof writingRoomParent>;
  readonly restoration: ReturnType<typeof writingRestoration>;
  readonly readingDocument: EditingSession["view"]["reading"];
  readonly reviewingDraft: boolean;
};

export function writingInput(host: WritingInputHost) {
  function isCommandClick(event: MouseEvent) {
    return event.button === 0 && commandOnly(event);
  }

  function linkedNote(event: MouseEvent) {
    if (!isCommandClick(event)) return;

    if (!(event.target instanceof Element) || !canFollowClick()) return;

    const link = event.target.closest<HTMLElement>("[data-note-path]");

    if (!link) return;

    const path = host.state.campaign?.notes.find(
      (note) => note.path === link.dataset.notePath,
    )?.path;

    if (path) {
      event.preventDefault();
      event.stopPropagation();

      return { path, fragment: link.dataset.noteFragment };
    }
  }

  function canFollowClick() {
    return host.canNavigate() && host.canLeave(host.session);
  }

  function openLinkedTab(event: MouseEvent) {
    const link = linkedNote(event);

    if (!link) return;

    const target = sourceTargetFromLink(link.path, link.fragment ?? "");

    if (target.kind === "block") {
      void host.openEmbedSource(target);
    } else {
      void host.openNote(target.path, "append");
    }
  }

  function handleGoKey(event: KeyboardEvent) {
    if (host.hasNativeGo) return;

    if (host.search.toggleFromKey(event, host.isMac)) return;

    if (host.search.open || !host.editor?.goState()) return;

    const command = keyboardGoCommand(event, host.isMac);

    if (!command) {
      return;
    }

    if (!event.repeat) {
      void host.goNavigation.run(command);
    }

    event.preventDefault();
    event.stopPropagation();
  }

  const shortcuts = {
    get isMac() {
      return host.isMac;
    },
    get canCreateNote() {
      return Boolean(host.state.campaign);
    },
    get tabs() {
      return host.tabs;
    },
    get activeTab() {
      return host.activeTab?.id;
    },
    activateTab: (tab: TabId) => host.activateNoteTab(tab),
    closeTab: (tab: TabId) => void host.closeNoteTab(tab),
    closeOverlay() {
      if (host.overlayVisible && !host.newNote.open) host.closeRail();
    },
    showNewNote: () => host.newNote.show(),
    toggleReading: () => {
      if (!host.search.open) void host.reading.toggle();
    },
  };

  function handleWindowKey(event: KeyboardEvent) {
    host.state.commandHeld = event.metaKey;

    if (host.search.open || host.noteMutationActive) return;

    host.reading.handleHistory(event);

    if (host.parentChooser.room && event.key === "Escape") {
      event.preventDefault();
      host.parentChooser.close();

      return;
    }

    handleWritingShortcut(shortcuts, event);
  }

  function textControlOwnsUndo() {
    const focus = document.activeElement;

    if (focus instanceof HTMLTextAreaElement) return true;

    if (focus instanceof HTMLInputElement) {
      return ["text", "search", "url", "tel", "email", "password", "number"].includes(focus.type);
    }

    return focus instanceof HTMLElement && focus.isContentEditable && !focus.matches(".cm-content");
  }

  function requestUndo() {
    if (!host.canNavigate()) return;

    if (host.search.open) return;

    if (host.editor?.isComposing() || host.editor?.isCreating()) return;

    host.restoration.requestUndo();
  }

  function handleUndoKey(event: KeyboardEvent) {
    if (!host.state.campaign || !undoShortcut(event, host.isMac)) return;

    if (event.isComposing || textControlOwnsUndo()) return;

    event.preventDefault();
    event.stopPropagation();
    requestUndo();
  }

  function undoFromMenu() {
    if (textControlOwnsUndo()) document.execCommand("undo");
    else requestUndo();
  }

  function editorMenuBlocked() {
    const { state, overlayVisible, readingDocument, reviewingDraft, noteMutationActive } = host;
    const modalAction = reviewingDraft || noteMutationActive;

    return state.closing || readingDocument || overlayVisible || modalAction;
  }

  function applyEditorMenuAction(action: EditorMenuAction) {
    if (editorMenuBlocked()) return;

    host.goNavigation.interruptReturn();
    host.editor?.runMenuAction(action);
  }

  return {
    handleGoKey,
    handleUndoKey,
    shortcuts,
    applyEditorMenuAction,
    undoFromMenu,
    handleWindowKey,
    linkedNote,
    openLinkedTab,
  };
}
