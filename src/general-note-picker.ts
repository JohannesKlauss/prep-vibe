import { Prec, StateEffect, StateField } from "@codemirror/state";
import {
  EditorView,
  keymap,
  showTooltip,
  tooltips,
  ViewPlugin,
  type TooltipView,
} from "@codemirror/view";
import { touchesHiddenText } from "./editor-projection";
import type { ActiveQuery } from "./general-note";

type Picker = { query: ActiveQuery; dismissed: boolean } | null;

const dismiss = StateEffect.define<null>();
export const suspendPicker = StateEffect.define<boolean>();
export const clearPicker = StateEffect.define<null>();

export function generalNotePicker(id: string, submit: (query: ActiveQuery) => boolean) {
  const listId = `${id}-note-picker`;
  const optionId = `${id}-general-note`;

  const field = StateField.define<{ picker: Picker; suspended: boolean }>({
    create: () => ({ picker: null, suspended: false }),
    update(value, tr) {
      if (tr.effects.some((effect) => effect.is(clearPicker))) {
        return { picker: null, suspended: false };
      }

      const suspend = tr.effects.find((effect) => effect.is(suspendPicker));

      if (suspend?.value) {
        return { ...value, suspended: true };
      }

      if (value.picker && tr.effects.some((effect) => effect.is(dismiss))) {
        return { picker: { ...value.picker, dismissed: true }, suspended: false };
      }

      if (!tr.docChanged && !tr.selection && !suspend) {
        return value;
      }

      const { main } = tr.newSelection;
      const suspended = suspend?.value ?? value.suspended;
      const toUtf16 = main.head;
      const line = tr.newDoc.lineAt(toUtf16);

      if (!main.empty) {
        return { picker: null, suspended };
      }

      const previous = value.picker;
      const previousStart = previous && tr.changes.mapPos(previous.query.fromUtf16, 1);

      const hasPrevious =
        previousStart !== null &&
        line.from <= previousStart &&
        previousStart < toUtf16 &&
        tr.newDoc.sliceString(previousStart, previousStart + 1) === "@";

      let fromUtf16 = hasPrevious ? previousStart : -1;

      if ((!hasPrevious || previous?.dismissed) && tr.docChanged) {
        tr.changes.iterChangedRanges((_from, _to, fromAfter, toAfter) => {
          const begin = Math.max(line.from, fromAfter);
          const end = Math.min(toUtf16, toAfter);
          const marker = tr.newDoc.sliceString(begin, end).lastIndexOf("@");

          if (marker >= 0) {
            fromUtf16 = begin + marker;
          }
        });
      }

      if (fromUtf16 < 0) {
        return { picker: null, suspended };
      }

      const title = tr.newDoc.sliceString(fromUtf16 + 1, toUtf16);
      const sameMarker = previousStart === fromUtf16;
      const dismissed = sameMarker && !!previous?.dismissed;

      return { picker: { query: { fromUtf16, toUtf16, title }, dismissed }, suspended };
    },
  });

  function query(view: EditorView) {
    const { picker, suspended } = view.state.field(field);

    return suspended || picker?.dismissed ? undefined : picker?.query;
  }

  function optionLabel(active: ActiveQuery | undefined) {
    const title = active?.title.trim();

    return title ? `Create “${title}” as General note` : "";
  }

  function close(view: EditorView) {
    if (!query(view)) {
      return false;
    }

    view.dispatch({ effects: dismiss.of(null) });

    return true;
  }

  function enter(view: EditorView) {
    const active = query(view);

    if (!active || view.composing) {
      return false;
    }

    if (!optionLabel(active)) {
      return close(view);
    }

    const range = view.state.changes({
      from: active.fromUtf16,
      to: active.toUtf16,
    });

    return !touchesHiddenText(view.state, range) && submit(active);
  }

  function makeTooltip(view: EditorView): TooltipView {
    const document = view.dom.ownerDocument;
    const dom = document.createElement("div");
    const option = document.createElement("div");
    dom.className = "general-note-picker";
    dom.id = listId;
    dom.setAttribute("role", "listbox");
    dom.setAttribute("aria-label", "Create a note");
    option.id = optionId;
    dom.append(option);

    function render() {
      const label = optionLabel(query(view));
      option.textContent = label || "Type a note title";

      if (label) {
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "true");
      } else {
        option.removeAttribute("role");
        option.removeAttribute("aria-selected");
      }
    }

    dom.addEventListener("mousedown", (event) => event.preventDefault());
    dom.addEventListener("click", () => enter(view));
    render();

    return { dom, update: render };
  }

  return [
    field,
    Prec.high(
      keymap.of([
        { key: "Escape", run: close },
        { key: "Enter", run: enter },
        { key: "ArrowUp", run: (view) => !!query(view) && !view.composing },
        { key: "ArrowDown", run: (view) => !!query(view) && !view.composing },
      ]),
    ),
    EditorView.domEventHandlers({
      blur: (_event, view) => {
        close(view);
      },
    }),
    showTooltip.compute([field], (state) => {
      const { picker, suspended } = state.field(field);

      return !suspended && picker && !picker.dismissed
        ? { pos: picker.query.toUtf16, create: makeTooltip }
        : null;
    }),
    tooltips({
      position: "absolute",
      tooltipSpace(view) {
        const { left, right, top, bottom } = view.scrollDOM.getBoundingClientRect();
        const viewport = view.dom.ownerDocument.documentElement;

        return {
          left: Math.max(0, left) + 8,
          right: Math.min(viewport.clientWidth, right) - 8,
          top: Math.max(0, top),
          bottom: Math.min(viewport.clientHeight, bottom),
        };
      },
    }),
    EditorView.contentAttributes.compute([field], (state) => () => {
      const { picker, suspended } = state.field(field);

      if (suspended || !picker || picker.dismissed) {
        return null;
      }

      const attributes = {
        "aria-controls": listId,
        "aria-autocomplete": "list",
      };

      if (optionLabel(picker.query)) {
        Object.assign(attributes, { "aria-activedescendant": optionId });
      }

      return attributes;
    }),
    ViewPlugin.define((view) => {
      const status = view.dom.ownerDocument.createElement("div");
      status.className = "general-note-announcement";
      status.setAttribute("role", "status");
      view.dom.append(status);

      return {
        update() {
          const label = optionLabel(query(view));

          if (status.textContent !== label) {
            status.textContent = label;
          }
        },
        destroy: () => status.remove(),
      };
    }),
    EditorView.theme({
      "&": { containerType: "inline-size" },
      "& .cm-tooltip.general-note-picker": {
        width: "min(364px, calc(100cqw - 16px))",
        background: "var(--elevated)",
        border: "1px solid var(--divider)",
        borderRadius: "8px",
        color: "var(--ink)",
        font: "13px/1.4 var(--chrome-family)",
        overflow: "auto",
        overflowWrap: "anywhere",
        padding: "12px",
      },
      ".general-note-picker > div": { padding: "5px 8px" },
      ".general-note-picker [aria-selected=true]": {
        background: "var(--selection)",
        borderRadius: "6px",
        boxShadow: "inset 0 0 0 1px var(--focus)",
        cursor: "pointer",
      },
      ".general-note-announcement": {
        clipPath: "inset(50%)",
        height: "1px",
        overflow: "hidden",
        position: "absolute",
        width: "1px",
      },
    }),
  ];
}
