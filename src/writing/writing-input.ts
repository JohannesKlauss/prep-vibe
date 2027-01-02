import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingNewNote } from "../campaign/creation/writing-new-note.svelte";
import { writingRestoration } from "../campaign/deletion/writing-restoration.svelte";
import { writingReading } from "./reader/writing-reading";
import { writingNoteParent } from "../campaign/note-parents/writing-note-parent.svelte";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt } from "../campaign/search/note-search";
import { GoNavigation, keyboardGoCommand } from "./navigation/go-navigation";
import type { NativeGoCommand } from "./navigation/go-command";
import type { writingCommandPalette } from "./command-palette/writing-command-palette.svelte";
import type { EditorMenuAction } from "./editor/editor-menu";
import { type DocumentTab, type OpenMode, type TabId } from "./note-tabs/tab-transitions";
import { type NotePath } from "../workspace/campaign-workspace";
import { sourceTargetFromLink, type SourceTarget } from "../authoring/note-links/source-target";
import type { SourceFocusOutcome } from "./navigation/source-focus";

import {
  handleWritingShortcut,
  isCommandClick,
  isComposingKey,
  undoShortcut,
  writingOverlayShortcut,
} from "./writing-shortcuts";

import type { EditingSession, Editor } from "./writing-screen-types";

export type WritingInputHost = {
  readonly hasNativeGo: boolean;
  readonly exportPdf: () => void;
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
  readonly palette: ReturnType<typeof writingCommandPalette>;
  readonly isMac: boolean;
  readonly editor: Editor | undefined;
  readonly goNavigation: GoNavigation<EditingSession>;
  readonly tabs: readonly DocumentTab[];
  readonly activeTab: DocumentTab | undefined;
  readonly activateNoteTab: (tab: TabId) => void;
  readonly closeNoteTab: (id: TabId, retry?: boolean) => Promise<void>;
  readonly overlayVisible: boolean;
  readonly newNote: ReturnType<typeof writingNewNote>;
  readonly reading: ReturnType<typeof writingReading<EditingSession>>;
  readonly noteMutationActive: boolean;
  readonly parentChooser: ReturnType<typeof writingNoteParent>;
  readonly restoration: ReturnType<typeof writingRestoration>;
  readonly readingDocument: EditingSession["view"]["reading"];
  readonly reviewingDraft: boolean;
};

export function writingInput(host: WritingInputHost) {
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

  function writingOverlayOpen() {
    return host.search.open || !!host.palette.view;
  }

  function canFind() {
    return (
      host.canNavigate() &&
      !writingOverlayOpen() &&
      !host.overlayVisible &&
      !host.readingDocument &&
      !host.state.closing &&
      !!host.editor &&
      !host.editor.isComposing() &&
      !host.editor.isCreating()
    );
  }

  function findInNote() {
    if (canFind()) host.editor?.findInNote()?.open();
  }

  function runGo(command: NativeGoCommand) {
    if (command === "command-palette") void host.palette.toggle();
    else if (command === "search-notes") host.search.toggle();
    else if (command === "find-in-note") findInNote();
    else if (!writingOverlayOpen()) void host.goNavigation.run(command);
  }

  function keyboardCommand(event: KeyboardEvent) {
    if (host.state.campaign) {
      const overlay = writingOverlayShortcut(event, host.isMac);

      if (overlay) return overlay;
    }

    if (writingOverlayOpen() || !host.editor?.goState()) return;

    return keyboardGoCommand(event, host.isMac);
  }

  function handleGoKey(event: KeyboardEvent) {
    if (host.hasNativeGo) return;

    const command = keyboardCommand(event);

    if (!command) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    if (!event.repeat && !isComposingKey(event)) runGo(command);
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
    showNewNote: () => host.newNote.show(),
    exportPdf: host.exportPdf,
    toggleReading: () => {
      if (!writingOverlayOpen()) void host.reading.toggle();
    },
  };

  function handleWindowKey(event: KeyboardEvent) {
    host.state.commandHeld = event.metaKey;

    if (writingOverlayOpen() || host.noteMutationActive) return;

    host.reading.handleHistory(event);

    if (host.parentChooser.choosingFor && event.key === "Escape") {
      event.preventDefault();
      host.parentChooser.close();

      return;
    }

    handleWritingShortcut(shortcuts, event);
  }

  function textControlOwnsHistory() {
    const focus = document.activeElement;

    if (focus instanceof HTMLTextAreaElement) return true;

    if (focus instanceof HTMLInputElement) {
      return ["text", "search", "url", "tel", "email", "password", "number"].includes(focus.type);
    }

    return focus instanceof HTMLElement && focus.isContentEditable && !focus.matches(".cm-content");
  }

  function canRunHistory() {
    return (
      host.canNavigate() &&
      !writingOverlayOpen() &&
      !host.editor?.isComposing() &&
      !host.editor?.isCreating()
    );
  }

  function requestUndo() {
    if (canRunHistory()) host.restoration.requestUndo();
  }

  function handleUndoKey(event: KeyboardEvent) {
    if (!host.state.campaign || !undoShortcut(event, host.isMac)) return;

    if (event.isComposing || textControlOwnsHistory()) return;

    event.preventDefault();
    event.stopPropagation();
    requestUndo();
  }

  function undoFromMenu() {
    if (textControlOwnsHistory()) document.execCommand("undo");
    else requestUndo();
  }

  function redoFromMenu() {
    if (textControlOwnsHistory()) {
      document.execCommand("redo");

      return;
    }

    if (!canRunHistory()) return;

    if (host.readingDocument) host.reading.runHistory(true);
    else host.editor?.runHistory(true);
  }

  function editorMenuBlocked() {
    const { state, overlayVisible, readingDocument, reviewingDraft, noteMutationActive } = host;
    const modalAction = reviewingDraft || noteMutationActive || !!host.palette.view;

    return state.closing || readingDocument || overlayVisible || modalAction;
  }

  function applyEditorMenuAction(action: EditorMenuAction) {
    if (editorMenuBlocked()) return;

    host.goNavigation.interruptReturn();
    host.editor?.runMenuAction(action);
  }

  return {
    canFind,
    findInNote,
    handleGoKey,
    runGo,
    handleUndoKey,
    shortcuts,
    applyEditorMenuAction,
    undoFromMenu,
    redoFromMenu,
    handleWindowKey,
    linkedNote,
    openLinkedTab,
  };
}
