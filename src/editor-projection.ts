import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  type Range,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  RectangleMarker,
  WidgetType,
  layer,
  type DecorationSet,
} from "@codemirror/view";
import { frontmatterEnd } from "./note-document";

type HiddenRange = { from: number; to: number };

type Protection = { metadataEnd: number; ranges: readonly HiddenRange[] };

const noteMarkdown = markdown({
  pasteURLAsLink: false,
  extensions: {
    defineNodes: ["ObsidianComment"],
    parseInline: [
      {
        name: "ObsidianComment",
        after: "Escape",
        parse(context, next, pos) {
          if (next !== 37 || context.char(pos + 1) !== 37) {
            return -1;
          }

          const end = context.slice(pos + 2, context.end).indexOf("%%");

          return end < 0
            ? -1
            : context.addElement(context.elt("ObsidianComment", pos, pos + end + 4));
        },
      },
    ],
  },
});

export const blockedEdit = StateEffect.define<null>();

class NoteTitle extends WidgetType {
  constructor(private readonly title: string) {
    super();
  }

  eq(other: NoteTitle) {
    return this.title === other.title;
  }

  toDOM(view: EditorView) {
    const heading = view.dom.ownerDocument.createElement("h1");
    heading.className = "note-heading note-title";
    heading.textContent = this.title;

    return heading;
  }
}

function readProtection(
  state: EditorState,
  tree: ReturnType<typeof syntaxTree>,
  previous: readonly HiddenRange[] = [],
): Protection {
  const source = state.sliceDoc();
  const end = frontmatterEnd(source);
  const ranges: HiddenRange[] = [];

  const metadataEnd = end ? end + Number(source[end] === "\n") : 0;

  if (metadataEnd) {
    ranges.push({ from: 0, to: metadataEnd });
  }

  tree.iterate({
    enter(node) {
      if (node.from < metadataEnd) {
        return;
      }

      let to = node.to;

      if (node.name !== "ObsidianComment") {
        if (node.name !== "Comment" && node.name !== "CommentBlock") {
          return;
        }

        const match = /^<!--[\s\S]*?-->/.exec(source.slice(node.from, node.to));

        if (!match) {
          return;
        }

        to = node.from + match[0].length;
      }

      const line = state.doc.lineAt(node.from);
      const last = state.doc.lineAt(to);

      const ownLines =
        !source.slice(line.from, node.from).trim() && !source.slice(to, last.to).trim();

      ranges.push(
        ownLines
          ? { from: line.from, to: Math.min(last.to + 1, source.length) }
          : { from: node.from, to },
      );
    },
  });

  // CodeMirror can finish parsing the offscreen tail in a later transaction.
  // Keep the ranges already known there until the parser reaches them again.
  const protectedEnd = ranges.at(-1)?.to ?? 0;

  const offscreen = previous.filter(
    ({ from, to }) => to > tree.length && from >= protectedEnd && from < to,
  );

  return { metadataEnd, ranges: ranges.concat(offscreen) };
}

const protection = StateField.define<Protection>({
  create: (state) => readProtection(state, noteMarkdown.language.parser.parse(state.sliceDoc())),
  update(value, tr) {
    const tree = syntaxTree(tr.state);

    if (!tr.docChanged && tree === syntaxTree(tr.startState)) {
      return value;
    }

    const mapped = value.ranges.map(({ from, to }) => ({
      from: tr.changes.mapPos(from, 1),
      to: tr.changes.mapPos(to, -1),
    }));

    return readProtection(tr.state, tree, mapped);
  },
});

function touchesHiddenText(tr: Transaction) {
  const { metadataEnd, ranges } = tr.startState.field(protection);
  const doc = tr.startState.doc;

  const needsDelimiterBreak =
    metadataEnd > 0 && metadataEnd === doc.length && doc.sliceString(doc.length - 1) !== "\n";

  let blocked = false;

  tr.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    blocked ||= ranges.some(
      (hidden) =>
        from < hidden.to && (to > hidden.from || (from === to && from === 0 && hidden.from === 0)),
    );
    blocked ||= needsDelimiterBreak && from === metadataEnd && insert.line(1).length > 0;
  });

  return blocked;
}

function visibleStart(ranges: readonly HiddenRange[]) {
  let position = 0;

  for (const { from, to } of ranges) {
    if (from !== position) {
      break;
    }

    position = to;
  }

  return position;
}

function hide(state: EditorState, from: number, to: number) {
  return Decoration.replace({
    block: state.doc.lineAt(from).number !== state.doc.lineAt(to).number,
  }).range(from, to);
}

function formattedRanges(state: EditorState, fallbackTitle: string | undefined) {
  const hidden = state.field(protection).ranges;
  const decorations: Range<Decoration>[] = [];

  for (const { from, to } of hidden) {
    decorations.push(hide(state, from, to));
  }

  if (fallbackTitle) {
    decorations.push(
      Decoration.widget({ widget: new NoteTitle(fallbackTitle), block: true, side: -1 }).range(
        visibleStart(hidden),
      ),
    );
  }

  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "Document") {
        return;
      }

      if (hidden.some(({ from, to }) => from <= node.from && node.to <= to)) {
        return false;
      }

      const { name, from, to } = node;
      const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);

      if (heading) {
        const line = state.doc.lineAt(from);
        const level = heading[2];
        decorations.push(
          Decoration.line({
            class: `note-heading note-h${level}`,
            attributes: {
              role: "heading",
              "aria-level": level,
            },
          }).range(line.from),
        );
        const firstMark = node.node.firstChild;
        const lastMark = node.node.lastChild;

        if (heading[1] === "ATX" && firstMark?.name === "HeaderMark") {
          const whitespace = /^[ \t]*/.exec(state.sliceDoc(firstMark.to, line.to))?.[0].length ?? 0;
          decorations.push(hide(state, firstMark.from, firstMark.to + whitespace));

          if (lastMark?.name === "HeaderMark" && lastMark.from > firstMark.from) {
            decorations.push(hide(state, lastMark.from, lastMark.to));
          }
        }

        return;
      }

      if (
        (name === "Emphasis" || name === "StrongEmphasis" || name === "InlineCode") &&
        state.doc.lineAt(from).number === state.doc.lineAt(to).number
      ) {
        const opening = node.node.firstChild;
        const closing = node.node.lastChild;

        const styles = {
          Emphasis: "note-italic",
          StrongEmphasis: "note-bold",
          InlineCode: "note-code",
        };

        if (opening && closing && opening.to < closing.from) {
          const inner = state.sliceDoc(opening.to, closing.from);

          if (name !== "InlineCode" || inner.trim() === inner) {
            decorations.push(
              Decoration.mark({ class: styles[name] }).range(opening.to, closing.from),
              hide(state, opening.from, opening.to),
              hide(state, closing.from, closing.to),
            );
          }
        }

        return;
      }

      if (name === "Link" && node.node.getChild("URL")) {
        const [opening, closing] = node.node.getChildren("LinkMark");

        if (
          opening &&
          closing &&
          opening.to < closing.from &&
          !/[\n\\&[\]]/.test(state.sliceDoc(opening.to, closing.from))
        ) {
          decorations.push(
            Decoration.mark({ class: "note-link" }).range(opening.to, closing.from),
            hide(state, from, opening.to),
            hide(state, closing.from, to),
          );

          return false;
        }
      }
    },
  });

  return Decoration.set(decorations, true);
}

function atomicHiddenRanges(state: EditorState): DecorationSet {
  return Decoration.set(
    state.field(protection).ranges.map(({ from, to }) => hide(state, from, to)),
    true,
  );
}

function visibleEndpoint(position: number, ranges: readonly HiddenRange[]) {
  const hidden = ranges.find(({ from, to }) => from < position && position < to);

  if (!hidden) {
    return position;
  }

  return position - hidden.from < hidden.to - position ? hidden.from : hidden.to;
}

function visibleSelection(state: EditorState): SelectionRange {
  const selection = state.selection.main;
  const { ranges } = state.field(protection);
  const anchor = visibleEndpoint(selection.anchor, ranges);
  const head = visibleEndpoint(selection.head, ranges);

  return EditorSelection.range(anchor, head);
}

function projectedSelectionLayer(cursor: boolean) {
  return layer({
    above: cursor,
    class: cursor ? "projected-caret-layer" : "projected-selection-layer",
    update: (update) =>
      update.selectionSet ||
      update.geometryChanged ||
      update.startState.field(protection) !== update.state.field(protection),
    markers(view) {
      const shown = visibleSelection(view.state);

      if (shown.eq(view.state.selection.main) || shown.empty !== cursor) {
        return [];
      }

      return RectangleMarker.forRange(
        view,
        cursor ? "projected-caret" : "projected-selection",
        shown,
      );
    },
  });
}

export function formattedNote(fallbackTitle: string | undefined) {
  const projection = StateField.define<DecorationSet>({
    create: (state) => formattedRanges(state, fallbackTitle),
    update(value, tr) {
      return tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? formattedRanges(tr.state, fallbackTitle)
        : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return [
    noteMarkdown,
    protection,
    projection,
    EditorView.editorAttributes.of((view) =>
      visibleSelection(view.state).eq(view.state.selection.main)
        ? null
        : { class: "projected-selection-active" },
    ),
    projectedSelectionLayer(false),
    projectedSelectionLayer(true),
    EditorView.atomicRanges.of((view) => atomicHiddenRanges(view.state)),
    EditorState.transactionFilter.of((tr) => {
      if (
        tr.docChanged &&
        !tr.isUserEvent("undo") &&
        !tr.isUserEvent("redo") &&
        touchesHiddenText(tr)
      ) {
        return { effects: blockedEdit.of(null) };
      }

      return tr;
    }),
  ];
}

export function firstVisiblePosition(state: EditorState) {
  const position = visibleStart(state.field(protection).ranges);

  // Put the caret after the opening ATX marker when the note starts with a heading.
  const text = state.doc.lineAt(position).text.slice(position - state.doc.lineAt(position).from);

  return position + (/^#{1,6}[ \t]+/.exec(text)?.[0].length ?? 0);
}
