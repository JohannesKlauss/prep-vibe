import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, type NotePath } from "../../workspace/campaign-workspace";
import {
  activeTab,
  commitTabLayout,
  planOpen,
  planClose,
  restoreLayout,
  tabId,
  type TabState,
  type NoteTab,
  type OpenMode,
} from "./tab-transitions";

const navigation = fc.record({
  mode: fc.constantFrom("append" as const, "replace" as const, "close" as const),
  target: fc.nat(12),
});

function closePath(state: TabState, path: NotePath): TabState {
  const index = state.tabs.findIndex((tab) => tab.path === path);
  const tab = state.tabs[index];

  if (!tab) return state;
  const neighbor = state.tabs[index + 1] ?? state.tabs[index - 1];
  const next = planClose(state, tab.id);
  expect.assert(next);
  expect(next.next.active).toBe(state.active === tab.id ? neighbor?.id : state.active);

  return next.next;
}

function openPath(state: TabState, candidate: NoteTab, mode: OpenMode) {
  const existing = state.tabs.find((tab) => tab.path === candidate.path);
  const opened = planOpen(state, candidate, mode);

  if (existing) expect(opened.next.active).toBe(existing.id);
  else if (mode === "append" && state.tabs.length === 8)
    expect(opened.retiring).toEqual(state.tabs[0]);
  expect(activeTab(opened.next)?.path).toBe(candidate.path);

  return opened.next;
}

it("keeps a unique bounded strip and its active neighbor across navigation", () => {
  fc.assert(
    fc.property(fc.array(navigation, { minLength: 10, maxLength: 80 }), (actions) => {
      let state: TabState = { tabs: [] };

      for (const [index, { mode, target }] of actions.entries()) {
        const path = v.parse(notePath, target + ".md");
        const id = v.parse(tabId, "00000000-0000-4000-8000-" + String(index).padStart(12, "0"));
        state = mode === "close" ? closePath(state, path) : openPath(state, { path, id }, mode);
        expect(state.tabs.length).toBeLessThanOrEqual(8);
        expect(new Set(state.tabs.map((tab) => tab.path)).size).toBe(state.tabs.length);
        expect(state.tabs.filter((tab) => tab.id === state.active)).toHaveLength(
          Number(state.tabs.length > 0),
        );
      }
    }),
  );
});

it("restores only distinct available notes and activates the next surviving note", () => {
  const notes = ["a", "b", "c"].map((title) => ({ path: v.parse(notePath, title + ".md"), title }));
  const [a, b, c] = notes;
  const tabs = [a, b, b, c];
  expect(restoreLayout({ tabs, active: b.path }, [a, c])).toEqual({ tabs: [a, c], active: c.path });
});

it("rejects a stale transition after a competing tab opens", () => {
  const initial: TabState = { tabs: [] };
  const id = v.parse(tabId, "00000000-0000-4000-8000-000000000001");

  const open = (name: string) =>
    planOpen(initial, { id, path: v.parse(notePath, name + ".md") }, "append");

  const earlier = open("A");
  const later = commitTabLayout(initial, open("B"));
  expect.assert(later);
  expect(commitTabLayout(later, earlier)).toBeUndefined();
  expect(activeTab(later)?.path).toBe("B.md");
});
