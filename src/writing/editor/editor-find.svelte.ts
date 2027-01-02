import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type ViewUpdate } from "@codemirror/view";
import { readPfmDocument } from "./editor-pfm-state";
import { range } from "../../authoring/pfm/pfm-tree";
import {
  findMatches,
  matchPosition,
  moveMatch,
  selectedQuery,
  type NoteMatch,
} from "./find-matches";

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

function widgetFields(view: EditorView) {
  const fields = new Map<number | "title", NodeListOf<Element>>();
  fields.set("title", view.dom.querySelectorAll(".note-document-title h1 button"));

  for (const table of view.dom.querySelectorAll("[data-random-table]")) {
    fields.set(view.posAtDOM(table), table.querySelectorAll("h2, .outcome > span:last-child"));
  }

  return fields;
}

function widgetRange(fields: ReturnType<typeof widgetFields>, match: NoteMatch) {
  if (match.kind !== "widget") return;
  const text = fields.get(match.position)?.[match.field]?.firstChild;

  if (!(text instanceof Text) || text.length < match.toUtf16) return;

  const range = new Range();
  range.setStart(text, match.fromUtf16);
  range.setEnd(text, match.toUtf16);

  return range;
}

function highlightWidgets(view: EditorView, found: Results) {
  if (!CSS.highlights) return;

  const active = new Highlight();
  const others = new Highlight();
  const fields = widgetFields(view);

  for (const [index, match] of found.matches.entries()) {
    const range = widgetRange(fields, match);

    if (range) (index === found.index ? active : others).add(range);
  }

  CSS.highlights.set("find-match", others);
  CSS.highlights.set("find-current", active);
}

function clearWidgets() {
  CSS.highlights?.delete("find-match");
  CSS.highlights?.delete("find-current");
}

function runFind(view: EditorView, change: FindAction) {
  const transaction = view.state.update({ effects: changeFind.of(change) });
  const next = transaction.state.field(results);
  const match = next?.matches[next.index];
  view.dispatch(transaction);

  if (!match) return;

  if (match.kind === "widget" && match.position === "title") {
    view.scrollDOM.scrollTop = 0;
  } else {
    view.dispatch({ effects: EditorView.scrollIntoView(matchPosition(match), { y: "center" }) });
  }
}

export function createNoteFind() {
  let found = $state.raw<Results>();
  let input: HTMLInputElement | undefined;

  function update({ view, state, viewportChanged }: ViewUpdate) {
    const next = state.field(results);

    if (next === found && !viewportChanged) return;

    if (next) highlightWidgets(view, next);
    else if (found) clearWidgets();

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
      if (found) clearWidgets();
      found = undefined;
    },
  };
}

export type NoteFind = ReturnType<ReturnType<typeof createNoteFind>["connect"]>;
