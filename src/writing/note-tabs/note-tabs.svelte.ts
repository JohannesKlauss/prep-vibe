import { SvelteMap } from "svelte/reactivity";
import * as v from "valibot";
import type { NoteEntry, NotePath } from "../../workspace/campaign-workspace";
import {
  activeTab,
  commitTabLayout,
  type SavedTab,
  type TabLayout,
  planOpen,
  planClose,
  restoreLayout,
  tabId,
  type NoteTab,
  type OpenMode,
  type TabId,
  type TabState,
  type TabTransition,
} from "./tab-transitions";

type SessionWithPath = { snapshot: { path: NotePath } };

function createTab(note: SavedTab): NoteTab {
  return { id: v.parse(tabId, crypto.randomUUID()), ...note };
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
      tabs: this.tabs.map(({ path }) => ({ path })),
      active: this.active?.path,
    };
  }

  find(path: NotePath) {
    return this.#sessions.get(path);
  }

  get openedSessions() {
    return this.#sessions.values();
  }

  reset(layout: TabLayout | undefined, notes: readonly NoteEntry[]) {
    this.#sessions.clear();
    this.#parked = [];
    const restored = restoreLayout(layout, notes);
    const tabs = restored.tabs.map(createTab);
    this.#state = { tabs, active: tabs.find(({ path }) => path === restored.active)?.id };
  }

  keepForGo(parked: readonly Session[]) {
    this.#parked = parked;
    this.#prune();
  }

  planOpen(path: NotePath, mode: OpenMode): TabTransition {
    return planOpen(this.#state, createTab({ path }), mode);
  }

  planClose(id: TabId) {
    return planClose(this.#state, id);
  }

  // The host settles a retiring draft before committing its transition.
  commit(transition: TabTransition, opened?: Session) {
    const layout = commitTabLayout(this.#state, transition);

    if (!layout) return false;

    if (opened) this.#sessions.set(opened.snapshot.path, opened);
    this.#state = layout;

    this.#prune();

    return true;
  }

  forgetSession(path: NotePath) {
    this.#sessions.delete(path);
  }

  rekey(from: NotePath, to: NotePath) {
    const session = this.#sessions.get(from);

    if (session) {
      this.#sessions.delete(from);
      this.#sessions.set(to, session);
    }

    this.#state = {
      ...this.#state,
      tabs: this.tabs.map((tab) => (tab.path === from ? { ...tab, path: to } : tab)),
    };
  }

  #prune() {
    for (const [path, session] of this.#sessions) {
      if (!this.tabs.some((tab) => tab.path === path) && !this.#parked.includes(session)) {
        this.#sessions.delete(path);
      }
    }
  }
}
