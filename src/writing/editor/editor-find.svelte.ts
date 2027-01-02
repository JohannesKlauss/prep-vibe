import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type ViewUpdate } from "@codemirror/view";
import { revealMatch, widgetHighlights } from "./editor-find-widgets";
import { readPfmDocument } from "./editor-pfm-state";
import { range } from "../../authoring/pfm/pfm-tree";
import { findMatches, moveMatch, selectedQuery, type NoteMatch } from "./find-matches";

type Results = { query: string; matches: NoteMatch[]; index: number };

type FindAction = { query: string } | { direction: 1 | -1 };

const changeFind = StateEffect.define<FindAction | null>();
const current = Decoration.mark({ class: "find-current" });
const other = Decoration.mark({ class: "find-match" });

function search(state: EditorState, query: string): Results {
  return { query, matches: findMatches(readPfmDocument(state), query), index: 0 };
}

const results = StateField.define<Results | undefined>({
  create: () => undefined,
  update(value, transaction) {
    const change = transaction.effects.find((effect) => effect.is(changeFind))?.value;

    if (change === null) return undefined;

    if (change && "query" in change) return search(transaction.state, change.query);

    if (!value) return undefined;

    if (change) return { ...value, index: moveMatch(value, change.direction) };

    if (readPfmDocument(transaction.state) !== readPfmDocument(transaction.startState)) {
      return search(transaction.state, value.query);
    }

    return value;
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const found = state.field(field);

      if (!found) return Decoration.none;

      const marks = found.matches.flatMap((match, index) => {
        if (match.kind !== "source") return [];

        return (index === found.index ? current : other).range(match.fromUtf16, match.toUtf16);
      });

      return Decoration.set(marks);
    }),
});

function runFind(view: EditorView, change: FindAction) {
  view.dispatch({ effects: changeFind.of(change) });
  const found = view.state.field(results);
  const match = found?.matches[found.index];

  if (!match) return;

  revealMatch(view, match);
}

export function createNoteFind() {
  let found = $state.raw<Results>();
  let input: HTMLInputElement | undefined;
  const widgets = widgetHighlights(() => found);

  function update({ view, state, viewportChanged }: ViewUpdate) {
    const next = state.field(results);

    if (next === found && !viewportChanged) return;

    if (next || found) widgets.update(view, next);

    found = next;
  }

  function connect(view: EditorView) {
    function focusInput() {
      input?.focus({ preventScroll: true });
    }

    return {
      get results() {
        return found;
      },
      open() {
        if (!found) {
          const { from, to } = view.state.selection.main;
          runFind(view, { query: selectedQuery(readPfmDocument(view.state), range(from, to)) });
        }

        focusInput();
        input?.select();
      },
      bindInput(element: HTMLInputElement) {
        input = element;
        focusInput();
        input.select();
      },
      search: (query: string) => runFind(view, { query }),
      move(direction: 1 | -1) {
        if (found?.matches.length) runFind(view, { direction });
        focusInput();
      },
      close(restoreFocus: boolean) {
        input = undefined;

        if (!found) return;
        view.dispatch({ effects: changeFind.of(null) });

        if (restoreFocus) view.focus();
      },
    };
  }

  return {
    extension: [results, EditorView.updateListener.of(update)],
    connect,
    destroy() {
      if (found) widgets.destroy();
      found = undefined;
    },
  };
}

export type NoteFind = ReturnType<ReturnType<typeof createNoteFind>["connect"]>;
