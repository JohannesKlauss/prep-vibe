import fc from "fast-check";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { campaignKey, notePath } from "../../workspace/campaign-workspace";
import { pdfFilename } from "../../workspace/campaign-pdf-store";
import { readTabLayout, writeTabLayout } from "./tab-layout";
import {
  activeTab,
  commitTabLayout,
  planOpen,
  planClose,
  planRekeyPdf,
  restoreLayout,
  sameDocument,
  tabId,
  type DocumentRef,
  type DocumentTab,
  type TabState,
  type OpenMode,
} from "./tab-transitions";

const navigation = fc.record({
  mode: fc.constantFrom("append" as const, "replace" as const, "close" as const),
  target: fc.nat(12),
});

function note(name: string): Extract<DocumentRef, { kind: "note" }> {
  return { kind: "note", path: v.parse(notePath, name + ".md") };
}

function pdf(name: string): Extract<DocumentRef, { kind: "pdf" }> {
  return { kind: "pdf", name: v.parse(pdfFilename, name + ".pdf") };
}

function id(index: number) {
  return v.parse(tabId, "00000000-0000-4000-8000-" + String(index).padStart(12, "0"));
}

function closeDocument(state: TabState, document: DocumentRef): TabState {
  const index = state.tabs.findIndex((tab) => sameDocument(tab.document, document));
  const tab = state.tabs[index];

  if (!tab) return state;
  const neighbor = state.tabs[index + 1] ?? state.tabs[index - 1];
  const next = planClose(state, tab.id);
  expect.assert(next);
  expect(next.next.active).toBe(state.active === tab.id ? neighbor?.id : state.active);

  return next.next;
}

function openDocument(state: TabState, candidate: DocumentTab, mode: OpenMode) {
  const existing = state.tabs.find((tab) => sameDocument(tab.document, candidate.document));
  const opened = planOpen(state, candidate, mode);

  if (existing) expect(opened.next.active).toBe(existing.id);
  else if (mode === "append" && state.tabs.length === 8)
    expect(opened.retiring).toEqual(state.tabs[0]);
  expect(activeTab(opened.next)?.document).toEqual(candidate.document);

  return opened.next;
}

function mixedLayout(targets: readonly number[], selected: number): TabState {
  let state: TabState = { tabs: [] };

  for (const [index, target] of targets.entries()) {
    const document = target % 2 === 0 ? note(String(target)) : pdf(String(target));
    state = planOpen(state, { document, id: id(index) }, "append").next;
  }

  const chosen = state.tabs[selected % state.tabs.length];

  return chosen ? planOpen(state, chosen, "append").next : state;
}

it("keeps a unique bounded strip and its active neighbor across mixed navigation", () => {
  fc.assert(
    fc.property(fc.array(navigation, { minLength: 10, maxLength: 80 }), (actions) => {
      let state: TabState = { tabs: [] };

      for (const [index, { mode, target }] of actions.entries()) {
        const document = target % 2 === 0 ? note(String(target)) : pdf(String(target));
        state =
          mode === "close"
            ? closeDocument(state, document)
            : openDocument(state, { document, id: id(index) }, mode);
        expect(state.tabs.length).toBeLessThanOrEqual(8);
        expect(new Set(state.tabs.map(({ document }) => JSON.stringify(document))).size).toBe(
          state.tabs.length,
        );
        expect(state.tabs.filter((tab) => tab.id === state.active)).toHaveLength(
          Number(state.tabs.length > 0),
        );
      }
    }),
  );
});

it("keeps tab identity and active selection when rekeying a PDF", () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.nat(20), { maxLength: 8 }),
      fc.nat(20),
      fc.nat(20),
      fc.boolean(),
      (targets, source, selected, existingName) => {
        const from = pdf(String(source));
        const to = pdf(existingName ? String((source + 1) % 21) : `renamed-${source}`);
        const state = mixedLayout(targets, selected);
        const previous = state.tabs.find((tab) => sameDocument(tab.document, from));
        const destination = state.tabs.find((tab) => sameDocument(tab.document, to));
        const rekeyed = planRekeyPdf(state, { from: from.name, to: to.name })?.next ?? state;

        if (state.active !== destination?.id) expect(rekeyed.active).toBe(state.active);

        expect(rekeyed.tabs.some((tab) => tab.id === rekeyed.active)).toBe(rekeyed.tabs.length > 0);
        expect(rekeyed.tabs).toEqual(
          state.tabs
            .filter((tab) => tab !== destination)
            .map((tab) => (tab === previous ? { id: tab.id, document: to } : tab)),
        );

        const reopened = planOpen(rekeyed, { document: to, id: id(100) }, "append").next;
        expect(activeTab(reopened)?.document).toEqual(to);

        if (previous) {
          expect(reopened.active).toBe(previous.id);
          expect(reopened.tabs).toBe(rekeyed.tabs);
        }
      },
    ),
  );
});

it("restores only distinct available documents and activates the next surviving tab", () => {
  const [a, b, c] = [note("a"), pdf("a"), pdf("c")];
  const tabs = [a, b, b, c];
  expect(restoreLayout({ tabs, active: b }, [a, c])).toEqual({ tabs: [a, c], active: c });
});

it("restores the same note slot from legacy storage with a pending move", () => {
  const campaign = v.parse(campaignKey, "b".repeat(64));
  const from = note("Notes/Écho");
  const to = note("Notes/écho");
  const actual = { ...to, path: v.parse(notePath, to.path.normalize("NFD")) };
  const sibling = note("Notes/Dispatch");

  const legacy = {
    tabs: [{ path: sibling.path }, { path: from.path }],
    active: from.path,
    pendingMove: { from: from.path, to: to.path },
  };

  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(legacy) });

  try {
    expect(readTabLayout(campaign, [{ path: from.path, title: "Écho" }])).toEqual({
      tabs: [sibling, from],
      active: from,
    });
    expect(readTabLayout(campaign, [{ path: actual.path, title: "écho" }])).toEqual({
      tabs: [sibling, actual],
      active: actual,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("persists and restores PDFs alongside a pending note move", () => {
  const storage = new Map<string, string>();
  const campaign = v.parse(campaignKey, "b".repeat(64));
  const from = note("Écho");
  const to = note("écho");
  const manual = pdf("Écho");
  const layout = { tabs: [manual, from], active: manual };

  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
  });

  try {
    expect(writeTabLayout(campaign, layout, { from: from.path, to: to.path })).toBe(true);
    const saved = storage.values().next().value;
    expect.assert(saved);
    expect(JSON.parse(saved)).toMatchObject({
      tabs: [{ path: from.path }],
      pendingMove: { from: from.path, to: to.path },
    });
    expect(readTabLayout(campaign, [{ path: to.path, title: "écho" }])).toEqual({
      tabs: [manual, to],
      active: manual,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the active note readable by earlier versions in a note-only campaign", () => {
  const campaign = v.parse(campaignKey, "b".repeat(64));
  const first = note("First");
  const second = note("Second");
  const setItem = vi.fn<(key: string, value: string) => void>();

  vi.stubGlobal("localStorage", { setItem });

  try {
    expect(writeTabLayout(campaign, { tabs: [first, second], active: second })).toBe(true);
    const saved = setItem.mock.calls[0]?.[1];
    expect.assert(saved);
    expect(JSON.parse(saved)).toMatchObject({
      tabs: [{ path: first.path }, { path: second.path }],
      active: second.path,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("rejects a stale transition after a competing tab opens", () => {
  const initial: TabState = { tabs: [] };
  const open = (document: DocumentRef) => planOpen(initial, { id: id(1), document }, "append");

  const earlier = open(note("A"));
  const later = commitTabLayout(initial, open(pdf("B")));
  expect.assert(later);
  expect(commitTabLayout(later, earlier)).toBeUndefined();
  expect(activeTab(later)?.document).toEqual(pdf("B"));
});
