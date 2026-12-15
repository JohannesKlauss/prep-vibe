import { SvelteMap } from "svelte/reactivity";
import * as v from "valibot";
import type { Campaign, NotePath } from "../../workspace/campaign-workspace";
import type { PdfFilename, PdfMove } from "../../workspace/campaign-pdf-store";
import type { PdfPosition } from "../pdf-viewer/pdf-position";
import {
  activeTab,
  commitTabLayout,
  type DocumentRef,
  type DocumentTab,
  noteTabPath,
  type TabLayout,
  planOpen,
  planClose,
  planRekeyPdf,
  restoreLayout,
  sameDocument,
  tabId,
  type OpenMode,
  type TabId,
  type TabState,
  type TabTransition,
} from "./tab-transitions";

type SessionWithPath = { snapshot: { path: NotePath } };

function createTab(document: DocumentRef): DocumentTab {
  return { id: v.parse(tabId, crypto.randomUUID()), document };
}

export class TabSessions<Session extends SessionWithPath> {
  #state = $state.raw<TabState>({ tabs: [] });
  #sessions = new SvelteMap<NotePath, Session>();
  #pdfPositions = new SvelteMap<TabId, PdfPosition>();
  #parked = $state.raw<readonly Session[]>([]);

  get tabs() {
    return this.#state.tabs;
  }

  get active() {
    return activeTab(this.#state);
  }

  get current() {
    const path = noteTabPath(this.active);

    return path && this.#sessions.get(path);
  }

  get pdfPosition() {
    const active = this.active;

    return active?.document.kind === "pdf" ? this.#pdfPositions.get(active.id) : undefined;
  }

  setPdfPosition(tab: DocumentTab, position: PdfPosition) {
    if (tab.document.kind === "pdf" && this.active === tab) {
      this.#pdfPositions.set(tab.id, position);
    }
  }

  get mountedSessions() {
    const visible = this.tabs.flatMap((tab) => {
      const path = noteTabPath(tab);
      const session = path && this.#sessions.get(path);

      return session ? [session] : [];
    });

    return [...new Set([...visible, ...this.#parked])];
  }

  get layout(): TabLayout {
    return {
      tabs: this.tabs.map(({ document }) => document),
      active: this.active?.document,
    };
  }

  find(path: NotePath) {
    return this.#sessions.get(path);
  }

  get openedSessions() {
    return this.#sessions.values();
  }

  reset(layout: TabLayout | undefined, { notes, pdfs }: Pick<Campaign, "notes" | "pdfs">) {
    this.#sessions.clear();
    this.#pdfPositions.clear();
    this.#parked = [];

    const documents: DocumentRef[] = [
      ...notes.map(({ path }) => ({ kind: "note" as const, path })),
      ...pdfs.map(({ name }) => ({ kind: "pdf" as const, name })),
    ];

    const { tabs: restored, active } = restoreLayout(layout, documents);
    const tabs = restored.map(createTab);
    this.#state = {
      tabs,
      active: tabs.find(({ document }) => active && sameDocument(document, active))?.id,
    };
  }

  keepForGo(parked: readonly Session[]) {
    this.#parked = parked;
    this.#prune();
  }

  planOpen(document: DocumentRef, mode: OpenMode): TabTransition {
    return planOpen(this.#state, createTab(document), mode);
  }

  planOpenNote(path: NotePath, mode: OpenMode): TabTransition {
    return this.planOpen({ kind: "note", path }, mode);
  }

  planClose(id: TabId) {
    return planClose(this.#state, id);
  }

  commit(transition: TabTransition, opened?: Session) {
    const layout = commitTabLayout(this.#state, transition);

    if (!layout) return false;

    const retiring = transition.retiring;

    if (retiring?.document.kind === "pdf") this.#pdfPositions.delete(retiring.id);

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
      tabs: this.tabs.map((tab) =>
        noteTabPath(tab) === from ? { ...tab, document: { kind: "note", path: to } } : tab,
      ),
    };
  }

  rekeyPdf(move: PdfMove) {
    const transition = planRekeyPdf(this.#state, move);

    if (transition) this.commit(transition);
  }

  removePdf(name: PdfFilename) {
    const tab = this.tabs.find(({ document }) => document.kind === "pdf" && document.name === name);
    const removal = tab && this.planClose(tab.id);

    if (removal) this.commit(removal);
  }

  #prune() {
    for (const [path, session] of this.#sessions) {
      if (!this.tabs.some((tab) => noteTabPath(tab) === path) && !this.#parked.includes(session)) {
        this.#sessions.delete(path);
      }
    }
  }
}
