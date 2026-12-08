import * as v from "valibot";
import type { NoteEntry, NotePath } from "../../workspace/campaign-workspace";
import type { NoteFormat } from "../../authoring/import/note-import";

export type SavedTab = { path: NotePath; format?: NoteFormat };

export type TabLayout = { tabs: readonly SavedTab[]; active?: NotePath };

export const tabId = v.pipe(v.string(), v.uuid(), v.brand("TabId"));

export type TabId = v.InferOutput<typeof tabId>;

export type NoteTab = SavedTab & { id: TabId };

export type OpenMode = "append" | "replace";

export type TabState = { active?: TabId; tabs: readonly NoteTab[] };

export type TabTransition = { before: TabState; next: TabState; retiring?: NoteTab };

const maxNoteTabs = 8;

export function activeTab(state: TabState) {
  return state.tabs.find((tab) => tab.id === state.active);
}

export function restoreLayout(
  layout: TabLayout | undefined,
  notes: readonly NoteEntry[],
): TabLayout {
  if (!layout) {
    return { tabs: [] };
  }

  const available = new Set(notes.map((note) => note.path));

  const tabs = layout.tabs.filter((tab) => available.delete(tab.path)).slice(0, maxNoteTabs);

  const formerIndex = layout.tabs.findIndex((tab) => tab.path === layout.active);
  const right = layout.tabs.slice(Math.max(0, formerIndex));

  const next = right.find((saved) => tabs.some((tab) => tab.path === saved.path));
  const active = tabs.find((tab) => tab.path === next?.path) ?? tabs.at(-1);

  return { tabs, active: active?.path };
}

export function planOpen(before: TabState, candidate: NoteTab, mode: OpenMode): TabTransition {
  const existing = before.tabs.find((tab) => tab.path === candidate.path);

  if (existing) {
    return { before, next: { ...before, active: existing.id } };
  }

  const active = activeTab(before);

  if (mode === "replace" && active) {
    return {
      before,
      next: {
        ...before,
        tabs: before.tabs.map((tab) => (tab === active ? { ...candidate, id: tab.id } : tab)),
      },
      retiring: active,
    };
  }

  const retiring = before.tabs.length >= maxNoteTabs ? before.tabs[0] : undefined;
  const remaining = retiring ? before.tabs.slice(1) : before.tabs;

  return { before, next: { active: candidate.id, tabs: [...remaining, candidate] }, retiring };
}

export function planClose(
  before: TabState,
  id: TabId,
): (TabTransition & { retiring: NoteTab }) | undefined {
  const index = before.tabs.findIndex((tab) => tab.id === id);

  if (index < 0) {
    return undefined;
  }

  const tabs = before.tabs.filter((tab) => tab.id !== id);
  const active = before.active === id ? (tabs[index] ?? tabs[index - 1])?.id : before.active;

  return { before, next: { active, tabs }, retiring: before.tabs[index] };
}

export function commitTabLayout(
  current: TabState,
  transition: TabTransition,
  opened?: SavedTab,
): TabState | undefined {
  if (current !== transition.before) return undefined;
  const next = transition.next;

  if (!opened) return next;

  return {
    ...next,
    tabs: next.tabs.map((tab) =>
      tab.path === opened.path ? { ...tab, format: opened.format } : tab,
    ),
  };
}
