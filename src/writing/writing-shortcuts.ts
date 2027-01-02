import type { DocumentTab, TabId } from "./note-tabs/tab-transitions";
import type { GoCommand, NativeGoCommand } from "./navigation/go-command";

const overlayShortcuts = new Map<string, Exclude<NativeGoCommand, GoCommand>>([
  ["p", "command-palette"],
  ["o", "search-notes"],
  ["f", "find-in-note"],
]);

type ShortcutHost = {
  readonly isMac: boolean;
  readonly canCreateNote: boolean;
  readonly tabs: readonly DocumentTab[];
  readonly activeTab?: TabId;
  activateTab(tab: TabId): void;
  closeTab(tab: TabId): void;
  showNewNote: () => void;
  exportPdf: () => void;
  toggleReading: () => void;
};

export function commandOnly(event: KeyboardEvent | MouseEvent) {
  return event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

export function isCommandClick(event: MouseEvent) {
  return event.button === 0 && commandOnly(event);
}

export function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.key === "Process" || event.keyCode === 229;
}

function firstPress(event: KeyboardEvent) {
  return !event.repeat && !event.isComposing;
}

function handleTabShortcut(host: ShortcutHost, event: KeyboardEvent) {
  if (!commandOnly(event) || host.tabs.length === 0) return false;

  const shortcut = event.key.toLowerCase();
  const indexedTab = /^[1-8]$/.test(shortcut) ? host.tabs[Number(shortcut) - 1] : undefined;

  if (shortcut !== "w" && !indexedTab) return false;

  runShortcut(event, () => {
    if (indexedTab) host.activateTab(indexedTab.id);
    else if (host.activeTab) host.closeTab(host.activeTab);
  });

  return true;
}

function primaryModifierOnly(event: KeyboardEvent, isMac: boolean) {
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export function writingOverlayShortcut(event: KeyboardEvent, isMac: boolean) {
  const extraModifier = event.altKey || event.shiftKey;

  if (extraModifier || !primaryModifierOnly(event, isMac)) return;

  return overlayShortcuts.get(event.key.toLowerCase());
}

export function undoShortcut(event: KeyboardEvent, isMac: boolean) {
  if (event.shiftKey || event.altKey) return false;

  return event.key.toLowerCase() === "z" && primaryModifierOnly(event, isMac);
}

function newNoteShortcut(event: KeyboardEvent, isMac: boolean) {
  return (
    event.key.toLowerCase() === "n" &&
    primaryModifierOnly(event, isMac) &&
    !event.shiftKey &&
    !event.altKey
  );
}

function exportOrReadingShortcut(event: KeyboardEvent, isMac: boolean) {
  return event.key.toLowerCase() === "e" && primaryModifierOnly(event, isMac) && !event.altKey;
}

function runShortcut(event: KeyboardEvent, action: () => void) {
  event.preventDefault();

  if (firstPress(event)) action();
}

export function handleWritingShortcut(host: ShortcutHost, event: KeyboardEvent) {
  if (handleTabShortcut(host, event)) return;

  if (exportOrReadingShortcut(event, host.isMac)) {
    return runShortcut(event, event.shiftKey ? host.toggleReading : host.exportPdf);
  }

  if (host.canCreateNote && newNoteShortcut(event, host.isMac)) {
    runShortcut(event, host.showNewNote);
  }
}
