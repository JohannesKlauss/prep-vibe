import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Line,
  type Transaction,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  showTooltip,
  tooltips,
  ViewPlugin,
  type TooltipView,
} from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { noteContext } from "./editor-projection";
import { proposeGeneralNote, type ActiveQuery } from "./general-note";

type Picker = { query: ActiveQuery; dismissed: boolean; message?: string } | null;

const dismiss = StateEffect.define<null>();
export const suspendPicker = StateEffect.define<boolean>();
export const clearPicker = StateEffect.define<null>();
export const pickerMessage = StateEffect.define<string>();

type PickerState = { picker: Picker; suspended: boolean };

function applyPickerEffects(value: PickerState, tr: Transaction, suspend?: StateEffect<boolean>) {
  if (tr.effects.some((effect) => effect.is(clearPicker))) {
    return { picker: null, suspended: false };
  }

  if (suspend?.value) {
    return { ...value, suspended: true };
  }

  if (!value.picker) {
    return undefined;
  }

  if (tr.effects.some((effect) => effect.is(dismiss))) {
    return { picker: { ...value.picker, dismissed: true }, suspended: false };
  }

  const message = tr.effects.find((effect) => effect.is(pickerMessage));

  return message ? { ...value, picker: { ...value.picker, message: message.value } } : undefined;
}

function previousMarker(tr: Transaction, picker: Picker, line: Line) {
  if (!picker) {
    return undefined;
  }

  const start = tr.changes.mapPos(picker.query.fromUtf16, 1);

  if (start < line.from || start >= tr.newSelection.main.head) {
    return undefined;
  }

  return tr.newDoc.sliceString(start, start + 1) === "@" ? start : undefined;
}

function findNewMarker(tr: Transaction, line: Line, previousStart?: number) {
  if (!tr.docChanged) {
    return previousStart;
  }

  let start = previousStart;

  tr.changes.iterChangedRanges((_from, _to, fromAfter, toAfter) => {
    const begin = Math.max(line.from, fromAfter);
    const end = Math.min(tr.newSelection.main.head, toAfter);

    for (const match of tr.newDoc.sliceString(begin, end).matchAll(/@/g)) {
      const marker = begin + match.index;
      const before = tr.newDoc.sliceString(Math.max(line.from, marker - 1), marker);

      if (marker === line.from || /[\s([{“"‘']/u.test(before)) {
        start = marker;
      }
    }
  });

  return start;
}

function canUpdateQuery(tr: Transaction) {
  return tr.newSelection.main.empty && !tr.isUserEvent("undo") && !tr.isUserEvent("redo");
}

function readPicker(previous: Picker, tr: Transaction): Picker {
  if (!canUpdateQuery(tr)) {
    return null;
  }

  const toUtf16 = tr.newSelection.main.head;
  const line = tr.newDoc.lineAt(toUtf16);
  const oldStart = previousMarker(tr, previous, line);
  const lookForNew = oldStart === undefined || previous?.dismissed;
  const fromUtf16 = lookForNew ? findNewMarker(tr, line, oldStart) : oldStart;

  if (fromUtf16 === undefined) {
    return null;
  }

  const title = tr.newDoc.sliceString(fromUtf16 + 1, toUtf16);
  const sameMarker = oldStart === fromUtf16;

  return {
    query: { fromUtf16, toUtf16, title },
    dismissed: sameMarker && !!previous?.dismissed,
  };
}

function updatePicker(value: PickerState, tr: Transaction): PickerState {
  const suspend = tr.effects.find((effect) => effect.is(suspendPicker));
  const effected = applyPickerEffects(value, tr, suspend);

  if (effected) {
    return effected;
  }

  const changed = tr.docChanged || tr.selection;

  if (!changed && !suspend) {
    return value;
  }

  return {
    picker: readPicker(value.picker, tr),
    suspended: suspend?.value ?? value.suspended,
  };
}

function proposedPresentation(state: EditorState, title: string) {
  const campaign = state.facet(noteContext)?.campaign;
  const directory = campaign?.generalNotesDirectory ?? "Notes";
  const proposed = proposeGeneralNote(title, campaign?.notes ?? [], directory);

  if (Result.isSuccess(proposed)) {
    return { label: `Create “${proposed.value.title}” as General note`, canCreate: true };
  }

  const label =
    proposed.error === "path-taken"
      ? `“${directory}/${title.trim()}.md” already exists. Edit the title to try again.`
      : "Use a visible note title without slashes or control characters.";

  return { label, canCreate: false };
}

export function generalNotePicker(id: string, submit: (query: ActiveQuery) => boolean) {
  const listId = `${id}-note-picker`;
  const optionId = `${id}-general-note`;

  const field = StateField.define<PickerState>({
    create: () => ({ picker: null, suspended: false }),
    update: updatePicker,
  });

  function activePicker(state: EditorState) {
    const { picker, suspended } = state.field(field);

    return suspended || picker?.dismissed ? undefined : picker;
  }

  function presentation(state: EditorState) {
    const active = activePicker(state);

    if (!active) {
      return undefined;
    }

    if (active.message || !active.query.title.trim()) {
      return { label: active.message ?? "Type a note title", canCreate: false };
    }

    return proposedPresentation(state, active.query.title);
  }

  function close(view: EditorView) {
    if (!activePicker(view.state)) {
      return false;
    }

    view.dispatch({ effects: dismiss.of(null) });

    return true;
  }

  function enter(view: EditorView) {
    const active = activePicker(view.state);

    if (!active || view.composing) {
      return false;
    }

    if (!presentation(view.state)?.canCreate) {
      close(view);

      return false;
    }

    return submit(active.query);
  }

  function makeTooltip(view: EditorView): TooltipView {
    const document = view.dom.ownerDocument;
    const dom = document.createElement("div");
    const list = document.createElement("div");
    const option = document.createElement("div");
    const hints = document.createElement("div");
    dom.className = "general-note-picker";
    list.id = listId;
    list.setAttribute("aria-label", "Create a note");
    option.id = optionId;
    hints.className = "general-note-keys";
    hints.setAttribute("aria-hidden", "true");
    list.append(option);
    dom.append(list, hints);

    function render() {
      const current = presentation(view.state);
      option.textContent = current?.label ?? "";
      hints.textContent = current?.canCreate
        ? "↑↓ Select    ↵ Create and Link    Esc Dismiss"
        : "Esc Dismiss";

      if (current?.canCreate) {
        list.setAttribute("role", "listbox");
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "true");
      } else {
        list.removeAttribute("role");
        option.removeAttribute("role");
        option.removeAttribute("aria-selected");
      }
    }

    dom.addEventListener("mousedown", (event) => event.preventDefault());
    option.addEventListener("click", () => enter(view));
    render();

    return { dom, update: render };
  }

  function canNavigateOptions(view: EditorView) {
    return !view.composing && !!presentation(view.state)?.canCreate;
  }

  const extensions = [
    field,
    Prec.high(
      keymap.of([
        { key: "Escape", run: close },
        { key: "Enter", run: enter },
        { key: "ArrowUp", run: canNavigateOptions },
        { key: "ArrowDown", run: canNavigateOptions },
      ]),
    ),
    EditorView.domEventHandlers({
      blur: (_event, view) => {
        close(view);
      },
    }),
    showTooltip.compute([field], (state) => {
      const active = activePicker(state);

      return active ? { pos: active.query.toUtf16, create: makeTooltip } : null;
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
      if (!activePicker(state)) {
        return null;
      }

      const attributes = {
        "aria-controls": listId,
        "aria-autocomplete": "list",
      };

      if (presentation(state)?.canCreate) {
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
          const label = presentation(view.state)?.label ?? "";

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
      ".general-note-picker [id] > div": { padding: "5px 8px" },
      ".general-note-keys": {
        color: "var(--secondary)",
        fontSize: "11px",
        padding: "8px 8px 0",
        whiteSpace: "pre-wrap",
      },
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

  return { extensions, isActive: (state: EditorState) => !!activePicker(state) };
}
