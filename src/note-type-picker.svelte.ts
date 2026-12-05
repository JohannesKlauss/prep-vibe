import {
  Facet,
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
import { mount, unmount } from "svelte";
import NoteTypeOptions from "./NoteTypeOptions.svelte";
import { noteContext } from "./editor-pfm-state";
import {
  invalidTitlePrompt,
  targetForTitle,
  titleFromQuery,
  type ActiveQuery,
} from "./general-note";
import { noteType, noteTypeLabel, type NoteType } from "./note-properties";
import { starterSummary, type TypeOption, type TypePickerPresentation } from "./typed-note";

type Picker = {
  query: ActiveQuery;
  selected: NoteType;
  dismissed: boolean;
  message?: string;
} | null;

const dismiss = StateEffect.define<null>();
const selectType = StateEffect.define<NoteType>();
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

  const selection = tr.effects.find((effect) => effect.is(selectType));

  if (selection) {
    return { ...value, picker: { ...value.picker, selected: selection.value } };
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
  const history = tr.isUserEvent("undo") || tr.isUserEvent("redo");
  const selectionFits = tr.docChanged || tr.newSelection.eq(tr.startState.selection);

  return tr.newSelection.main.empty && !history && selectionFits;
}

const defaultChoice = { selected: "general", dismissed: false } as const;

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

function proposedPresentation(
  state: EditorState,
  active: NonNullable<Picker>,
): TypePickerPresentation | undefined {
  const context = state.facet(noteContext);

  if (!context) {
    return undefined;
  }

  const { campaign } = context;
  const { title } = active.query;
  const proposedTitle = titleFromQuery(title);

  if (Result.isFailure(proposedTitle)) {
    return { kind: "message", label: invalidTitlePrompt(title) };
  }

  const name = proposedTitle.value;
  const paths = new Set(campaign.notes.map((note) => note.path.normalize()));
  paths.add(context.path.normalize());

  const options = noteType.options.map((type): TypeOption => {
    const target = targetForTitle(name, campaign.createDirectories[type]);
    const available = !paths.has(target.normalize());

    return {
      type,
      label: noteTypeLabel(type) ?? "General note",
      summary: available ? starterSummary(type) : `“${target}” already exists`,
      available,
    };
  });

  return { kind: "choices", title: name, selected: active.selected, options };
}

export function noteTypePicker(id: string, submit: (query: ActiveQuery, type: NoteType) => void) {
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

    return active ? proposedPresentation(state, active) : undefined;
  }

  function close(view: EditorView) {
    if (!activePicker(view.state)) {
      return false;
    }

    view.dispatch({ effects: dismiss.of(null) });

    return true;
  }

  function choose(view: EditorView, type?: NoteType) {
    const active = activePicker(view.state);

    if (!active || view.composing) {
      return false;
    }

    const current = view.state.facet(presentation);

    if (current?.kind !== "choices") {
      close(view);

      return false;
    }

    const selection = type ?? current.selected;
    const option = current.options.find(({ type }) => type === selection);

    if (option?.available) {
      submit(active.query, selection);
    }

    // Consume Enter on an unavailable path so the query stays editable.
    return true;
  }

  function makeTooltip(view: EditorView): TooltipView {
    const dom = view.dom.ownerDocument.createElement("div");
    dom.className = "note-type-picker general-note-panel";

    let current = $state.raw(view.state.facet(presentation));

    const options = mount(NoteTypeOptions, {
      target: dom,
      props: {
        listId,
        get presentation() {
          return current;
        },
        onSelect: (type: NoteType) => {
          if (activePicker(view.state)?.selected !== type) {
            view.dispatch({ effects: selectType.of(type) });
          }
        },
        onChoose: (type: NoteType) => {
          choose(view, type);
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
    const active = activePicker(view.state);

    if (!active || view.composing || view.state.facet(presentation)?.kind !== "choices") {
      return false;
    }

    const types = noteType.options;
    const index = types.indexOf(active.selected);
    view.dispatch({
      effects: selectType.of(types[(index + direction + types.length) % types.length]),
    });

    return true;
  }

  const extensions = [
    field,
    presentation.compute([field, noteContext], presentPicker),
    Prec.high(
      keymap.of([
        { key: "Escape", run: close },
        { key: "Enter", run: (view) => choose(view) },
        { key: "ArrowUp", run: (view) => navigate(view, -1) },
        { key: "ArrowDown", run: (view) => navigate(view, 1) },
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
    EditorView.contentAttributes.compute([presentation], (state) => () => {
      const current = state.facet(presentation);

      if (current?.kind !== "choices") {
        return null;
      }

      return {
        "aria-controls": listId,
        "aria-autocomplete": "list",
        "aria-activedescendant": `${listId}-${current.selected}`,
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

          const selected =
            current?.kind === "choices"
              ? current.options.find(({ type }) => type === current.selected)
              : undefined;

          const label = selected
            ? `${selected.label}. ${selected.summary}`
            : current?.kind === "message"
              ? current.label
              : "";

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
