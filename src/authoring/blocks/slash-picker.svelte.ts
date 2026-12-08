import type { InsertChoice } from "./block-insertion";
import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Transaction,
} from "@codemirror/state";
import { EditorView, keymap, type TooltipView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { mount, unmount } from "svelte";
import { caretPicker } from "../../writing/editor/caret-picker";
import SlashOptions from "./SlashOptions.svelte";
import { dispatchEditorChange, isHistoryTransaction } from "../../writing/editor/editor-commands";
import {
  acceptsSlashQuery,
  planSlashInsertion,
  slashQueryAtCaret,
  type SlashQuery,
} from "./editor-slash";
import { noteContext } from "../../writing/editor/editor-pfm-state";
import type { EmbedWorkspace } from "../embeds/embed-workspace";

function continuesQuery(tr: Transaction, query: SlashQuery, previous: SlashQuery | null) {
  if (previous) {
    return query.fromUtf16 === tr.changes.mapPos(previous.fromUtf16, 1);
  }

  return tr.isUserEvent("input.type") && tr.docChanged && !query.text;
}

function readQuery(tr: Transaction, previous: SlashQuery | null): SlashQuery | null {
  if (isHistoryTransaction(tr)) {
    return null;
  }

  const query = slashQueryAtCaret(tr.state);

  return query && continuesQuery(tr, query, previous) && acceptsSlashQuery(tr.state, query)
    ? query
    : null;
}

function watchDismissal(view: EditorView, panel: HTMLElement, dismiss: () => void) {
  const listeners = new AbortController();
  const { signal } = listeners;
  // Keep the search or editor focused when an option is clicked.
  panel.addEventListener(
    "mousedown",
    (event) => {
      if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
    },
    { signal },
  );

  view.dom.ownerDocument.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.composedPath().includes(panel)) dismiss();
    },
    { capture: true, signal },
  );

  view.dom.addEventListener(
    "focusout",
    (event) => {
      const next = event.relatedTarget;

      const movedOutside = next instanceof Node && !panel.contains(next);

      if (movedOutside && next !== view.contentDOM) dismiss();
    },
    { signal },
  );

  return () => listeners.abort();
}

function setActiveOption(editor: HTMLElement, option: string | null) {
  if (option) {
    editor.setAttribute("aria-activedescendant", option);
  } else {
    editor.removeAttribute("aria-activedescendant");
  }
}

export function slashPicker(
  id: string,
  embeds: EmbedWorkspace,
  canEdit: (view: EditorView) => boolean,
) {
  const panelInset = 8;
  const rowInset = 8;
  const borderWidth = 1;
  const listId = `${id}-slash-options`;
  const dismiss = StateEffect.define<null>();

  const field = StateField.define<SlashQuery | null>({
    create: () => null,
    update(value, tr) {
      if (tr.effects.some((effect) => effect.is(dismiss))) return null;

      return tr.docChanged || tr.selection ? readQuery(tr, value) : value;
    },
  });

  let handleKey: ((key: string) => boolean) | undefined;

  function plannedInsertion(view: EditorView, current: SlashQuery | null, signal: AbortSignal) {
    if (!current) {
      return () => false;
    }

    const { doc } = view.state;

    const stillCurrent = () =>
      !signal.aborted && view.state.doc === doc && view.state.field(field) === current;

    return (choice: InsertChoice) => {
      if (!stillCurrent() || !canEdit(view)) {
        return false;
      }

      const plan = planSlashInsertion(view.state, current, choice);

      if (Result.isFailure(plan)) {
        return false;
      }

      dispatchEditorChange(view, plan.value, "input.slash");
      view.focus();

      return view.state.doc !== doc;
    };
  }

  function makeTooltip(view: EditorView): TooltipView {
    const doc = view.dom.ownerDocument;
    const dom = doc.createElement("div");
    dom.className = "slash-picker general-note-panel";
    let query = $state.raw(view.state.field(field));
    const lifetime = new AbortController();

    function clear() {
      if (view.state.field(field)) view.dispatch({ effects: dismiss.of(null) });
    }

    function prepareInsertion() {
      return plannedInsertion(view, view.state.field(field), lifetime.signal);
    }

    const component = mount(SlashOptions, {
      target: dom,
      props: {
        listId,
        get query() {
          return query?.text ?? "";
        },
        get host() {
          return view.state.facet(noteContext)!;
        },
        embeds,
        prepareInsertion,
        onClose: () => {
          view.focus();
          clear();
        },
        focusEditor: () => view.focus(),
        onActiveOption: (option: string | null) => setActiveOption(view.contentDOM, option),
      },
    });

    handleKey = component.handleKey;
    const stopDismissal = watchDismissal(view, dom, clear);

    return {
      dom,
      offset: { x: -(borderWidth + panelInset + rowInset), y: 0 },
      update(update) {
        query = update.state.field(field);
      },
      destroy() {
        lifetime.abort();
        handleKey = undefined;
        stopDismissal();
        setActiveOption(view.contentDOM, null);
        void unmount(component);
      },
    };
  }

  return {
    active: (state: EditorState) => !!state.field(field),
    extensions: [
      field,
      caretPicker(field, (query) => query?.fromUtf16, makeTooltip),
      Prec.highest(
        keymap.of(
          ["Escape", "Enter", "ArrowUp", "ArrowDown"].map((key) => ({
            key,
            run: (view) => !view.composing && canEdit(view) && !!handleKey?.(key),
          })),
        ),
      ),
      EditorView.contentAttributes.compute(
        [field],
        (state) => () =>
          state.field(field) ? { "aria-controls": listId, "aria-autocomplete": "list" } : null,
      ),
      EditorView.theme({
        "& .cm-tooltip.slash-picker": {
          width: "min(340px, calc(100cqw - 16px))",
          maxHeight: "calc(100vh - 60px)",
          "--note-popover-inset": `${panelInset}px`,
          "--picker-row-inset": `${rowInset}px`,
          zIndex: "20",
        },
      }),
    ],
  };
}
