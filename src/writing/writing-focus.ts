import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingReading } from "./reader/writing-reading";
import type { SourceRange } from "../authoring/pfm/pfm";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt, SearchResult } from "../campaign/search/note-search";
import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { type NoteTab, type OpenMode } from "./note-tabs/tab-transitions";
import { type NotePath } from "../workspace/campaign-workspace";

import type { EditingSession, Editor } from "./writing-screen-types";

export type WritingFocusHost = {
  readonly activeTab: NoteTab | undefined;
  readonly state: Pick<
    WritingScreenState,
    | "opening"
    | "closing"
    | "review"
    | "formatChoice"
    | "formatHeading"
    | "documentPane"
    | "readerJump"
    | "campaign"
  >;
  readonly focusInOverlay: boolean;
  readonly readingDocument: EditingSession["view"]["reading"];
  readonly reading: ReturnType<typeof writingReading<EditingSession>>;
  readonly editor: Editor | undefined;
  readonly showDeferredConflict: () => void;
  readonly editors: SvelteMap<EditingSession, Editor>;
  readonly search: ReturnType<typeof writingSearch<EditingSession>>;
  readonly openNote: (
    path: NotePath,
    mode?: OpenMode,
    focus?: boolean,
    excerpt?: RankedExcerpt,
  ) => Promise<void>;
};

export function writingFocus(host: WritingFocusHost) {
  async function focusNote() {
    const active = host.activeTab;
    const choice = host.state.formatChoice;
    await tick();

    if (active !== host.activeTab || choice !== host.state.formatChoice) return;

    if (!canFocusDocument()) return;

    focusDocument();
    host.showDeferredConflict();
  }

  function canFocusDocument() {
    const { opening, closing, review } = host.state;
    const transitionOpen = opening || closing;

    return !transitionOpen && !review && !host.focusInOverlay;
  }

  function focusDocument() {
    if (host.state.formatChoice) {
      host.state.formatHeading?.focus();
    } else if (host.readingDocument) {
      host.reading.focus();
    } else if (host.editor) {
      host.editor.focus();
    } else {
      host.state.documentPane.focus({ preventScroll: true });
    }
  }

  function scrollToPassage(opened: EditingSession, range: SourceRange) {
    const mounted = host.editors.get(opened);

    if (opened.view.reading) {
      opened.view.reading = mounted?.readDocument();
      host.state.readerJump = { session: opened, range };
    } else {
      mounted?.scrollToPassage(range.fromUtf16);
    }
  }

  function readingJump(opened: EditingSession) {
    if (host.state.readerJump?.session === opened) return host.state.readerJump.range.fromUtf16;
  }

  function finishReadingJump(opened: EditingSession) {
    if (host.state.readerJump?.session === opened) host.state.readerJump = undefined;
  }

  async function openSearchResult(result: SearchResult) {
    if (!host.search.open) return;

    const handle = host.state.campaign?.workspace;
    await host.search.dismiss();

    if (handle !== host.state.campaign?.workspace || host.search.open) return;

    await host.openNote(
      result.note.path,
      "append",
      true,
      result.kind === "text" ? result.excerpts[0] : undefined,
    );
  }

  return { focusNote, scrollToPassage, openSearchResult, readingJump, finishReadingJump };
}
