import * as v from "valibot";
import { notePath } from "../../workspace/campaign-workspace";
import { pdfFilename, type PdfMove } from "../../workspace/campaign-pdf-store";

export const documentRef = v.variant("kind", [
  v.object({ kind: v.literal("note"), path: notePath }),
  v.object({ kind: v.literal("pdf"), name: pdfFilename }),
]);

export type DocumentRef = Readonly<v.InferOutput<typeof documentRef>>;

export type TabLayout = Readonly<{ tabs: readonly DocumentRef[]; active?: DocumentRef }>;

export const tabId = v.pipe(v.string(), v.uuid(), v.brand("TabId"));

export type TabId = v.InferOutput<typeof tabId>;

export type DocumentTab = Readonly<{ id: TabId; document: DocumentRef }>;

export type OpenMode = "append" | "replace";

export type TabState = { active?: TabId; tabs: readonly DocumentTab[] };

export type TabTransition = { before: TabState; next: TabState; retiring?: DocumentTab };

const maxTabs = 8;

export function activeTab(state: TabState) {
  return state.tabs.find((tab) => tab.id === state.active);
}

export function noteTabPath(tab: DocumentTab | undefined) {
  return tab?.document.kind === "note" ? tab.document.path : undefined;
}

export function sameDocument(left: DocumentRef, right: DocumentRef) {
  return left.kind === "note"
    ? right.kind === "note" && left.path === right.path
    : right.kind === "pdf" && left.name === right.name;
}

function documentKey(document: DocumentRef) {
  return document.kind === "note" ? `note:${document.path}` : `pdf:${document.name}`;
}

export function restoreLayout(
  layout: TabLayout | undefined,
  documents: readonly DocumentRef[],
): TabLayout {
  if (!layout) return { tabs: [] };

  const available = new Set(documents.map(documentKey));

  const tabs = layout.tabs
    .filter((document) => available.delete(documentKey(document)))
    .slice(0, maxTabs);

  const selected = layout.active && documentKey(layout.active);
  const formerIndex = layout.tabs.findIndex((document) => documentKey(document) === selected);
  const right = layout.tabs.slice(Math.max(0, formerIndex));
  const next = right.find((saved) => tabs.some((document) => sameDocument(document, saved)));

  return { tabs, active: next ?? tabs.at(-1) };
}

export function planOpen(before: TabState, candidate: DocumentTab, mode: OpenMode): TabTransition {
  const existing = before.tabs.find((tab) => sameDocument(tab.document, candidate.document));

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

  const retiring = before.tabs.length >= maxTabs ? before.tabs[0] : undefined;
  const remaining = retiring ? before.tabs.slice(1) : before.tabs;

  return { before, next: { active: candidate.id, tabs: [...remaining, candidate] }, retiring };
}

export function planClose(
  before: TabState,
  id: TabId,
): (TabTransition & { retiring: DocumentTab }) | undefined {
  const index = before.tabs.findIndex((tab) => tab.id === id);

  if (index < 0) return undefined;

  const tabs = before.tabs.filter((tab) => tab.id !== id);
  const active = before.active === id ? (tabs[index] ?? tabs[index - 1])?.id : before.active;

  return { before, next: { active, tabs }, retiring: before.tabs[index] };
}

export function rekeyPdfTab(state: TabState, { from, to }: PdfMove): TabState {
  if (from === to) return state;

  const target = state.tabs.find(
    ({ document }) => document.kind === "pdf" && document.name === from,
  );

  if (!target) return state;

  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab === target ? { ...target, document: { kind: "pdf", name: to } } : tab,
    ),
  };
}

export function commitTabLayout(
  current: TabState,
  transition: TabTransition,
): TabState | undefined {
  return current === transition.before ? transition.next : undefined;
}
