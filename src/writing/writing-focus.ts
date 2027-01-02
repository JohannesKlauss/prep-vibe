import type { WritingScreenState } from "./writing-screen-state.svelte";
import { writingReading } from "./reader/writing-reading";
import type { SourceRange } from "../authoring/pfm/pfm";
import { writingSearch } from "../campaign/search/writing-search.svelte";
import type { RankedExcerpt, SearchResult } from "../campaign/search/note-search";
import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { noteTabPath, type DocumentTab, type OpenMode } from "./note-tabs/tab-transitions";
import { type NotePath } from "../workspace/campaign-workspace";
import type { SourceTarget } from "../authoring/note-links/source-target";
import { embedUnavailableMessages } from "../authoring/embeds/embed-content";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import {
  resolveSourceFocus,
  type SourceFocus,
  type SourceFocusOutcome,
} from "./navigation/source-focus";

import type { EditingSession, Editor } from "./writing-screen-types";

export type WritingFocusHost = {
  readonly activeTab: DocumentTab | undefined;
  readonly state: Pick<
    WritingScreenState,
    "opening" | "closing" | "documentPane" | "readerJump" | "campaign" | "noteRequest"
  >;
  readonly focusInOverlay: boolean;
  readonly readingDocument: EditingSession["view"]["reading"];
  readonly reading: ReturnType<typeof writingReading<EditingSession>>;
  readonly editor: Editor | undefined;
  readonly session: EditingSession | undefined;
  readonly canEditNote: (session: EditingSession) => boolean;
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
  const overlayFocus = {
    captureFocus() {
      const element = document.activeElement;

      return element instanceof HTMLElement && element !== document.body ? element : undefined;
    },
    restoreFocus(origin: HTMLElement | undefined) {
      const target =
        origin?.isConnected && !origin.closest("[inert], [hidden]")
          ? origin
          : host.state.documentPane;

      target.focus({ preventScroll: true });
    },
  };

  async function focusNote() {
    const active = host.activeTab;
    await tick();

    if (active !== host.activeTab) return;

    if (!canFocusDocument()) return;

    focusDocument();
  }

  function canFocusDocument() {
    const { opening, closing } = host.state;
    const transitionOpen = opening || closing;

    return !transitionOpen && !host.focusInOverlay;
  }

  function focusDocument() {
    if (host.activeTab?.document.kind === "pdf") {
      const pane = host.state.documentPane;
      const viewport = pane.querySelector<HTMLElement>("[data-pdf-viewport]");
      (viewport ?? pane).focus({ preventScroll: true });
    } else if (host.readingDocument) {
      host.reading.focus();
    } else if (host.editor) {
      host.editor.focus();
    } else {
      host.state.documentPane.focus({ preventScroll: true });
    }
  }

  function activeSource(path: NotePath, requestId: number) {
    if (host.state.noteRequest !== requestId || !canFocusDocument()) return undefined;

    const { activeTab: tab, session } = host;

    return tab && noteTabPath(tab) === path && session ? { tab, session } : undefined;
  }

  function unavailableSource(
    session: EditingSession,
    reason: "missing-block" | "ambiguous-block",
  ): SourceFocusOutcome {
    session.view.sourceNotice =
      reason === "missing-block"
        ? embedUnavailableMessages["missing-block"]
        : embedUnavailableMessages.ambiguous;
    host.state.documentPane.focus({ preventScroll: true });

    return { kind: reason };
  }

  function focusBlock(
    session: EditingSession,
    editor: Editor,
    intent: SourceFocus,
  ): SourceFocusOutcome {
    const source = editor.readDocument();

    if (!source) return { kind: "superseded" };

    const target = resolveSourceFocus(source, intent);

    if (Result.isFailure(target)) return unavailableSource(session, target.error);

    if (Option.isNone(target.value)) return unavailableSource(session, "missing-block");

    if (editor.focusSourceTarget(target.value.value)) return { kind: "focused" };

    host.state.documentPane.focus({ preventScroll: true });

    return { kind: "superseded" };
  }

  function focusReadySource(
    session: EditingSession,
    editor: Editor,
    target: SourceTarget,
    request: { tab: DocumentTab["id"]; requestId: number },
  ): SourceFocusOutcome {
    session.view.sourceNotice = undefined;

    if (target.kind === "note") {
      editor.focus();

      return { kind: "focused" };
    }

    if (host.canEditNote(session)) {
      return focusBlock(session, editor, { ...request, path: target.path, anchor: target.anchor });
    }

    const status = session.view.status;

    return status.kind === "failed"
      ? { kind: "failed", error: status.error }
      : { kind: "superseded" };
  }

  async function focusSource(target: SourceTarget, requestId: number): Promise<SourceFocusOutcome> {
    const before = activeSource(target.path, requestId);

    if (!before) return { kind: "superseded" };

    before.session.view.reading = undefined;
    await tick();
    const after = activeSource(target.path, requestId);
    const { editor } = host;

    if (after?.tab.id !== before.tab.id) return { kind: "superseded" };

    if (after.session !== before.session) return { kind: "superseded" };

    return editor
      ? focusReadySource(after.session, editor, target, { tab: after.tab.id, requestId })
      : { kind: "superseded" };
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

  return {
    overlayFocus,
    focusNote,
    focusSource,
    scrollToPassage,
    openSearchResult,
    readingJump,
    finishReadingJump,
  };
}
