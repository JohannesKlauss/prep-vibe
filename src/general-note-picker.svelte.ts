import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Line,
  type Transaction,
} from "@codemirror/state";
import { EditorView, keymap, tooltips, ViewPlugin, type TooltipView } from "@codemirror/view";
import { mount, unmount } from "svelte";
import { caretPicker } from "./caret-picker";
import GeneralNoteOptions from "./GeneralNoteOptions.svelte";
import { isHistoryTransaction } from "./editor-commands";
import { noteContext } from "./editor-pfm-state";
import { describeGeneralNote, proposeGeneralNote, type ActiveQuery } from "./general-note";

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
  return tr.newSelection.main.empty && !isHistoryTransaction(tr);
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

  return describeGeneralNote(
    title,
    proposeGeneralNote(title, campaign?.notes ?? [], directory),
    directory,
  );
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

    if (active.message) {
      return { label: active.message, canCreate: false };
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
    const dom = view.dom.ownerDocument.createElement("div");
    dom.className = "general-note-picker general-note-panel";

    let current = $state(presentation(view.state));

    const options = mount(GeneralNoteOptions, {
      target: dom,
      props: {
        mode: "inline",
        listId,
        optionId,
        get presentation() {
          return current;
        },
        onChoose: () => {
          enter(view);
        },
      },
    });

    dom.addEventListener("mousedown", (event) => event.preventDefault());

    return {
      dom,
      update(update) {
        current = presentation(update.state);
      },
      destroy: () => {
        void unmount(options);
      },
    };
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
    caretPicker(
      field,
      ({ picker, suspended }) =>
        suspended || picker?.dismissed ? undefined : picker?.query.toUtf16,
      makeTooltip,
    ),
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
