import { Option } from "byenull";
import * as v from "valibot";
import type { NotePath } from "./campaign-workspace";

const tabId = v.pipe(v.string(), v.uuid(), v.brand("TabId"));

export type TabId = v.InferOutput<typeof tabId>;

export type NoteTab = { id: TabId; path: NotePath };

export type TabState = { active: Option.Option<TabId>; tabs: readonly NoteTab[] };

export const maxNoteTabs = 8;
export const emptyTabs: TabState = { active: Option.none(), tabs: [] };

export function nextTabId() {
  return v.parse(tabId, crypto.randomUUID());
}

export function activeNoteTab(state: TabState) {
  if (Option.isSome(state.active)) {
    const active = state.active.value;

    return state.tabs.find((tab) => tab.id === active);
  }
}

export function planOpenTab(state: TabState, path: NotePath, next: TabId): TabState {
  const existing = state.tabs.find((tab) => tab.path === path);

  if (existing) {
    return { ...state, active: Option.some(existing.id) };
  }

  return {
    active: Option.some(next),
    tabs: [...state.tabs.slice(-(maxNoteTabs - 1)), { id: next, path }],
  };
}

export function replaceActiveTab(state: TabState, path: NotePath): TabState {
  const existing = state.tabs.find((tab) => tab.path === path);

  if (existing) {
    return { ...state, active: Option.some(existing.id) };
  }

  const active = activeNoteTab(state);

  return active
    ? { ...state, tabs: state.tabs.map((tab) => (tab === active ? { ...tab, path } : tab)) }
    : planOpenTab(state, path, nextTabId());
}

export function removeNoteTab(state: TabState, id: TabId): TabState {
  const index = state.tabs.findIndex((tab) => tab.id === id);

  if (index < 0) {
    return state;
  }

  const tabs = state.tabs.filter((tab) => tab.id !== id);

  const active =
    activeNoteTab(state)?.id === id
      ? Option.maybe(() => (tabs[index] ?? tabs[index - 1])?.id)
      : state.active;

  return { active, tabs };
}
