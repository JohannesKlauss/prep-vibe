import { SvelteMap } from "svelte/reactivity";
import * as v from "valibot";
import type { NoteEntry, NotePath } from "./campaign-workspace";
import type { NoteFormat } from "./note-import";
import type { SavedTab, TabLayout } from "./tab-layout";

const tabId = v.pipe(v.string(), v.uuid(), v.brand("TabId"));

export type TabId = v.InferOutput<typeof tabId>;

export type NoteTab = SavedTab & { id: TabId };

export type OpenMode = "append" | "replace";

type TabState = { active?: TabId; tabs: readonly NoteTab[] };

export type TabTransition = { before: TabState; next: TabState; retiring?: NoteTab };

type SessionWithPath = { snapshot: { path: NotePath }; format: NoteFormat };

const maxNoteTabs = 8;

function createTab(note: SavedTab): NoteTab {
  return { id: v.parse(tabId, crypto.randomUUID()), ...note };
}

function activeTab(state: TabState) {
  return state.tabs.find((tab) => tab.id === state.active);
}

function restoreLayout(layout: TabLayout | undefined, notes: readonly NoteEntry[]): TabState {
  if (!layout) {
    return { tabs: [] };
  }

  const available = new Set(notes.map((note) => note.path));

  const tabs = layout.tabs
    .filter((tab) => available.delete(tab.path))
    .slice(0, maxNoteTabs)
    .map(createTab);

  const formerIndex = layout.tabs.findIndex((tab) => tab.path === layout.active);
  const right = layout.tabs.slice(Math.max(0, formerIndex));

  const next = right.find((saved) => tabs.some((tab) => tab.path === saved.path));
  const active = tabs.find((tab) => tab.path === next?.path) ?? tabs.at(-1);

  return { tabs, active: active?.id };
}

export class TabSessions<Session extends SessionWithPath> {
  #state = $state.raw<TabState>({ tabs: [] });
  #sessions = new SvelteMap<NotePath, Session>();
  #parked = $state.raw<readonly Session[]>([]);

  get tabs() {
    return this.#state.tabs;
  }

  get active() {
    return activeTab(this.#state);
  }

  get current() {
    const active = this.active;

    return active && this.#sessions.get(active.path);
  }

  get mountedSessions() {
    const visible = this.tabs.flatMap((tab) => {
      const session = this.#sessions.get(tab.path);

      return session ? [session] : [];
    });

    return [...new Set([...visible, ...this.#parked])];
  }

  get layout(): TabLayout {
    return {
      tabs: this.tabs.map(({ path, format }) => ({ path, format })),
      active: this.active?.path,
    };
  }

  find(path: NotePath) {
    return this.#sessions.get(path);
  }

  async firstBlockedSession(
    settle: (session: Session) => Promise<boolean>,
    skipped?: ReadonlySet<Session>,
  ) {
    for (const session of this.#sessions.values()) {
      if (!skipped?.has(session) && !(await settle(session))) {
        return session;
      }
    }
  }

  reset(layout: TabLayout | undefined, notes: readonly NoteEntry[]) {
    this.#sessions.clear();
    this.#parked = [];
    this.#state = restoreLayout(layout, notes);
  }

  keepForGo(parked: readonly Session[]) {
    this.#parked = parked;
    this.#prune();
  }

  planOpen(path: NotePath, mode: OpenMode): TabTransition {
    const before = this.#state;
    const existing = before.tabs.find((tab) => tab.path === path);

    if (existing) {
      return { before, next: { ...before, active: existing.id } };
    }

    const active = activeTab(before);
    const note = { path, format: this.find(path)?.format };

    if (mode === "replace" && active) {
      return {
        before,
        next: {
          ...before,
          tabs: before.tabs.map((tab) => (tab === active ? { id: tab.id, ...note } : tab)),
        },
        retiring: active,
      };
    }

    const tab = createTab(note);
    const retiring = before.tabs.length >= maxNoteTabs ? before.tabs[0] : undefined;
    const remaining = retiring ? before.tabs.slice(1) : before.tabs;

    return { before, next: { active: tab.id, tabs: [...remaining, tab] }, retiring };
  }

  planClose(id: TabId): (TabTransition & { retiring: NoteTab }) | undefined {
    const before = this.#state;
    const index = before.tabs.findIndex((tab) => tab.id === id);

    if (index < 0) {
      return undefined;
    }

    const tabs = before.tabs.filter((tab) => tab.id !== id);
    const active = before.active === id ? (tabs[index] ?? tabs[index - 1])?.id : before.active;

    return { before, next: { active, tabs }, retiring: before.tabs[index] };
  }

  // The host settles a retiring draft before committing its transition.
  commit(transition: TabTransition, opened?: Session) {
    if (transition.before !== this.#state) {
      return false;
    }

    if (opened) {
      const { snapshot, format } = opened;
      this.#sessions.set(snapshot.path, opened);
      this.#state = {
        ...transition.next,
        tabs: transition.next.tabs.map((tab) =>
          tab.path === snapshot.path ? { ...tab, format } : tab,
        ),
      };
    } else {
      this.#state = transition.next;
    }

    this.#prune();

    return true;
  }

  forgetSession(path: NotePath) {
    this.#sessions.delete(path);
  }

  #prune() {
    for (const [path, session] of this.#sessions) {
      if (!this.tabs.some((tab) => tab.path === path) && !this.#parked.includes(session)) {
        this.#sessions.delete(path);
      }
    }
  }
}
