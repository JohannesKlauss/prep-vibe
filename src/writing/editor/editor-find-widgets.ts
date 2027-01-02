import { EditorView } from "@codemirror/view";
import { matchPosition, type NoteMatch } from "./find-matches";

type FindResults = { matches: readonly NoteMatch[]; index: number };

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

function highlightWidgets(view: EditorView, found: FindResults) {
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

function revealWidget(view: EditorView, match: NoteMatch) {
  const range = widgetRange(widgetFields(view), match);

  if (!range) return;

  const { top, bottom } = range.getBoundingClientRect();
  const viewport = view.scrollDOM.getBoundingClientRect();
  view.scrollDOM.scrollTop += (top + bottom - viewport.top - viewport.bottom) / 2;
}

export function revealMatch(view: EditorView, match: NoteMatch) {
  const position = matchPosition(match);
  view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });

  if (match.kind !== "widget" || !view.coordsAtPos(position)) return;

  if (match.position === "title") view.scrollDOM.scrollTop = 0;
  else revealWidget(view, match);
}

function tableChanged({ addedNodes, removedNodes }: MutationRecord) {
  return [...addedNodes, ...removedNodes].some(
    (node) => node instanceof Element && node.matches("[data-random-table]"),
  );
}

export function widgetHighlights(current: () => FindResults | undefined) {
  let observer: MutationObserver | undefined;

  function watchTables(view: EditorView, next: FindResults | undefined) {
    if (!next?.matches.some((match) => match.kind === "widget")) {
      observer?.disconnect();
      observer = undefined;

      return;
    }

    if (observer) return;

    observer = new MutationObserver((changes) => {
      const found = current();

      if (found && changes.some(tableChanged)) highlightWidgets(view, found);
    });
    observer.observe(view.contentDOM, { childList: true, subtree: true });
  }

  return {
    update(view: EditorView, next: FindResults | undefined) {
      watchTables(view, next);

      if (next) highlightWidgets(view, next);
      else clearWidgets();
    },
    destroy() {
      observer?.disconnect();
      clearWidgets();
    },
  };
}
