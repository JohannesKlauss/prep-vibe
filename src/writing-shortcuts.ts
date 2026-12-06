import type { NoteTab, TabId } from "./note-tabs.svelte";

type ShortcutHost = {
  readonly isMac: boolean;
  readonly canCreateNote: boolean;
  readonly tabs: readonly NoteTab[];
  readonly activeTab?: TabId;
  activateTab(tab: TabId): void;
  closeTab(tab: TabId): void;
  dismissFormat(): void;
  closeOverlay(): void;
  showNewNote(): void;
};

export function commandOnly(event: KeyboardEvent | MouseEvent) {
  return event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

function firstPress(event: KeyboardEvent) {
  return !event.repeat && !event.isComposing;
}

function handleTabShortcut(host: ShortcutHost, event: KeyboardEvent) {
  if (!commandOnly(event) || host.tabs.length === 0) return false;

  const shortcut = event.key.toLowerCase();
  const indexedTab = /^[1-8]$/.test(shortcut) ? host.tabs[Number(shortcut) - 1] : undefined;

  if (shortcut !== "w" && !indexedTab) return false;

  event.preventDefault();

  if (firstPress(event)) {
    if (indexedTab) host.activateTab(indexedTab.id);
    else if (host.activeTab) host.closeTab(host.activeTab);
  }

  return true;
}

function newNoteShortcut(event: KeyboardEvent, isMac: boolean) {
  if (event.key.toLowerCase() !== "n") return false;

  if (isMac) return commandOnly(event);

  return event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

export function handleWritingShortcut(host: ShortcutHost, event: KeyboardEvent) {
  if (handleTabShortcut(host, event)) return;

  if (event.key === "Escape") {
    host.dismissFormat();
    host.closeOverlay();
  }

  if (host.canCreateNote && newNoteShortcut(event, host.isMac)) {
    event.preventDefault();

    if (firstPress(event)) host.showNewNote();
  }
}

type SearchInputAction =
  | { kind: "up" | "down" | "dismiss" | "select" | "consume" }
  | { kind: "shortcut"; digit: string };

const searchActions = new Map<string, SearchInputAction>([
  ["ArrowUp", { kind: "up" }],
  ["ArrowDown", { kind: "down" }],
  ["Escape", { kind: "dismiss" }],
  ["Enter", { kind: "select" }],
  ["Tab", { kind: "consume" }],
]);

export function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.key === "Process" || event.keyCode === 229;
}

const consume = { kind: "consume" } as const;
const repeatingSearchKeys = new Set(["ArrowUp", "ArrowDown", "Tab"]);

export function searchInputAction(event: KeyboardEvent): SearchInputAction | undefined {
  if (isComposingKey(event)) return;

  if (commandOnly(event) && /^[0-9]$/.test(event.key)) {
    return event.repeat ? consume : { kind: "shortcut", digit: event.key };
  }

  const action = searchActions.get(event.key);

  if (!event.repeat || repeatingSearchKeys.has(event.key)) return action;

  return action && consume;
}
