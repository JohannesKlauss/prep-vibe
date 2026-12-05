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
import { caretPicker } from "./caret-picker";
import SlashOptions from "./SlashOptions.svelte";
import { dispatchEditorChange } from "./editor-commands";
import {
  acceptsSlashQuery,
  planSlashInsertion,
  slashQueryAtCaret,
  type InsertChoice,
  type SlashQuery,
} from "./editor-slash";
import { noteContext } from "./editor-pfm-state";
import type { EmbedWorkspace } from "./embed-workspace";

function readQuery(tr: Transaction, previous: SlashQuery | null): SlashQuery | null {
  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
    return null;
  }

  const query = slashQueryAtCaret(tr.state);

  if (!query) {
    return null;
  }

  const existing = previous && query.fromUtf16 === tr.changes.mapPos(previous.fromUtf16, 1);
  const slash = tr.isUserEvent("input.type") && tr.docChanged && !query.text;

  return (existing || slash) && acceptsSlashQuery(tr.state, query) ? query : null;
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

  function makeTooltip(view: EditorView): TooltipView {
    const doc = view.dom.ownerDocument;
    const dom = doc.createElement("div");
    dom.className = "slash-picker general-note-panel";
    let query = $state.raw(view.state.field(field));
    let mounted = true;

    function clear() {
      if (view.state.field(field)) view.dispatch({ effects: dismiss.of(null) });
    }

    function prepareInsertion() {
      const current = view.state.field(field);
      const { doc } = view.state;

      return (choice: InsertChoice) => {
        if (
          !mounted ||
          !current ||
          view.state.doc !== doc ||
          view.state.field(field) !== current ||
          !canEdit(view)
        ) {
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
        onActiveOption: (option: string | null) => {
          if (option) view.contentDOM.setAttribute("aria-activedescendant", option);
          else view.contentDOM.removeAttribute("aria-activedescendant");
        },
      },
    });

    handleKey = component.handleKey;
    const listeners = new AbortController();
    const { signal } = listeners;
    // Keep the search or editor focused when an option is clicked.
    dom.addEventListener(
      "mousedown",
      (event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      },
      { signal },
    );
    doc.addEventListener(
      "pointerdown",
      (event) => {
        if (!(event.target instanceof Node) || !dom.contains(event.target)) clear();
      },
      { capture: true, signal },
    );
    view.dom.addEventListener(
      "focusout",
      (event) => {
        const next = event.relatedTarget;

        if (next instanceof Node && !dom.contains(next) && next !== view.contentDOM) clear();
      },
      { signal },
    );

    return {
      dom,
      offset: { x: -(borderWidth + panelInset + rowInset), y: 0 },
      update(update) {
        query = update.state.field(field);
      },
      destroy() {
        mounted = false;
        handleKey = undefined;
        listeners.abort();
        view.contentDOM.removeAttribute("aria-activedescendant");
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
