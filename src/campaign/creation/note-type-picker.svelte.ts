import {
  Facet,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Line,
  type Transaction,
} from "@codemirror/state";
import { EditorView, keymap, tooltips, ViewPlugin, type TooltipView } from "@codemirror/view";
import { mount, unmount } from "svelte";
import NoteTypePopover from "./NoteTypePopover.svelte";
import { caretPicker } from "../../writing/editor/caret-picker";
import { isHistoryTransaction } from "../../writing/editor/editor-commands";
import { noteContext } from "../../writing/editor/editor-pfm-state";
import type { ActiveQuery } from "./note-creation";
import type { NoteEntry } from "../../workspace/campaign-workspace";
import type { NoteType } from "../notes/note-properties";
import {
  noteTypeOptionId,
  pickerAnnouncement,
  presentNoteTypes,
  stepNoteType,
  type TypePickerPresentation,
} from "./typed-note";

type Picker = {
  query: ActiveQuery;
  selected: NoteType;
  selectedMatch: number;
  dismissed: boolean;
  message?: string;
} | null;

const dismiss = StateEffect.define<null>();
const selectType = StateEffect.define<NoteType>();
const selectMatch = StateEffect.define<number>();
export const suspendPicker = StateEffect.define<boolean>();
export const clearPicker = StateEffect.define<null>();
export const pickerMessage = StateEffect.define<string>();

type PickerState = { picker: Picker; suspended: boolean };

function pickerSelection(picker: NonNullable<Picker>, tr: Transaction): Picker | undefined {
  const selection = tr.effects.find((effect) => effect.is(selectType));

  if (selection) return { ...picker, selected: selection.value };

  const match = tr.effects.find((effect) => effect.is(selectMatch));

  return match ? { ...picker, selectedMatch: match.value } : undefined;
}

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

  const selection = pickerSelection(value.picker, tr);

  if (selection) {
    return { ...value, picker: selection };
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
  const selectionFits = tr.docChanged || tr.newSelection.eq(tr.startState.selection);

  return tr.newSelection.main.empty && !isHistoryTransaction(tr) && selectionFits;
}

const defaultChoice = { selected: "general", selectedMatch: 0, dismissed: false } as const;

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
  const choice = oldStart === fromUtf16 && previous ? previous : defaultChoice;

  return {
    query: { fromUtf16, toUtf16, title },
    selected: choice.selected,
    selectedMatch: 0,
    dismissed: choice.dismissed,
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

export function noteTypePicker(
  id: string,
  submit: (query: ActiveQuery, type: NoteType) => void,
  link: (query: ActiveQuery, note: NoteEntry) => void,
) {
  const listId = `${id}-note-picker`;

  const field = StateField.define<PickerState>({
    create: () => ({ picker: null, suspended: false }),
    update: updatePicker,
  });

  function activePicker(state: EditorState) {
    const { picker, suspended } = state.field(field);

    return suspended || picker?.dismissed ? undefined : picker;
  }

  const presentation = Facet.define<
    TypePickerPresentation | undefined,
    TypePickerPresentation | undefined
  >({
    combine: (values) => values[0],
  });

  function presentPicker(state: EditorState): TypePickerPresentation | undefined {
    const active = activePicker(state);

    if (active?.message) {
      return { kind: "message", label: active.message };
    }

    const context = state.facet(noteContext);

    return active && context
      ? presentNoteTypes(context.campaign, context.path, active.query, {
          type: active.selected,
          match: active.selectedMatch,
        })
      : undefined;
  }

  function close(view: EditorView) {
    if (!activePicker(view.state)) {
      return false;
    }

    view.dispatch({ effects: dismiss.of(null) });

    return true;
  }

  function select(view: EditorView, type: NoteType) {
    if (activePicker(view.state)?.selected !== type) {
      view.dispatch({ effects: selectType.of(type) });
    }
  }

  function choose(view: EditorView) {
    if (view.composing) {
      return false;
    }

    const current = view.state.facet(presentation);

    if (current?.kind === "match") {
      if (current.selected === current.notes.length) {
        view.dispatch({ effects: selectMatch.of(-1) });
      } else {
        link(current.query, current.notes[current.selected]);
      }

      return true;
    }

    if (current?.kind !== "choices") {
      close(view);

      return false;
    }

    if (current.selected.plan) {
      submit(current.query, current.selected.type);
    }

    // Consume Enter on an unavailable path so the query stays editable.
    return true;
  }

  function makeTooltip(view: EditorView): TooltipView {
    const dom = view.dom.ownerDocument.createElement("div");
    dom.className = "note-type-picker general-note-panel";

    let current = $state.raw(view.state.facet(presentation));

    const options = mount(NoteTypePopover, {
      target: dom,
      props: {
        listId,
        get presentation() {
          return current;
        },
        onSelect: (type: NoteType) => select(view, type),
        onLink: (index: number) => {
          view.dispatch({ effects: selectMatch.of(index) });
          choose(view);
        },
        onCreate: () => view.dispatch({ effects: selectMatch.of(-1) }),
        onChoose: (type: NoteType) => {
          select(view, type);
          choose(view);
        },
      },
    });

    dom.addEventListener("mousedown", (event) => event.preventDefault());

    return {
      dom,
      update(update) {
        current = update.state.facet(presentation);
      },
      destroy: () => {
        void unmount(options);
      },
    };
  }

  function navigate(view: EditorView, direction: -1 | 1) {
    const current = view.state.facet(presentation);

    if (view.composing) return false;

    if (current?.kind === "match") {
      const count = current.notes.length + Number(current.canCreate);

      view.dispatch({
        effects: selectMatch.of((current.selected + direction + count) % count),
      });

      return true;
    }

    if (current?.kind !== "choices") {
      return false;
    }

    view.dispatch({
      effects: selectType.of(stepNoteType(current.selected.type, direction)),
    });

    return true;
  }

  const extensions = [
    field,
    presentation.compute([field, noteContext], presentPicker),
    Prec.high(
      keymap.of([
        { key: "Escape", run: close },
        { key: "Enter", run: choose },
        { key: "ArrowUp", run: (view) => navigate(view, -1) },
        { key: "ArrowDown", run: (view) => navigate(view, 1) },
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
    EditorView.contentAttributes.compute([presentation], (state) => () => {
      const current = state.facet(presentation);

      if (current?.kind !== "choices") {
        return null;
      }

      return {
        "aria-controls": listId,
        "aria-autocomplete": "list",
        "aria-activedescendant": noteTypeOptionId(listId, current.selected.type),
      };
    }),
    ViewPlugin.define((view) => {
      const status = view.dom.ownerDocument.createElement("div");
      status.className = "note-type-announcement";
      status.setAttribute("role", "status");
      view.dom.append(status);

      return {
        update() {
          const current = view.state.facet(presentation);

          const label = pickerAnnouncement(current);

          if (status.textContent !== label) {
            status.textContent = label;
          }
        },
        destroy: () => status.remove(),
      };
    }),
    EditorView.theme({
      "&": { containerType: "inline-size" },
      "& .cm-tooltip.note-type-picker": {
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        padding: "12px 4px",
        width: "min(364px, calc(100cqw - 16px))",
      },
      ".note-type-announcement": {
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
