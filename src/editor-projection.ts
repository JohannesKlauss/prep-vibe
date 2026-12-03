import { commonmarkLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  EditorState,
  StateEffect,
  StateField,
  type Range,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { frontmatterEnd } from "./note-document";

type HiddenRange = { from: number; to: number };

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

function openHiddenRanges(state: EditorState): HiddenRange[] {
  const source = state.sliceDoc();
  const end = frontmatterEnd(source);
  const ranges: HiddenRange[] = [];

  const metadataEnd = end ? end + Number(source[end] === "\n") : 0;

  if (metadataEnd) {
    ranges.push({ from: 0, to: metadataEnd });
  }

  commonmarkLanguage.parser.parse(source).iterate({
    enter(node) {
      if (node.from < metadataEnd || (node.name !== "Comment" && node.name !== "CommentBlock")) {
        return;
      }

      const text = source.slice(node.from, node.to);

      if (!text.startsWith("<!--") || !text.endsWith("-->")) {
        return;
      }

      const line = state.doc.lineAt(node.from);
      const last = state.doc.lineAt(node.to);

      const ownLines =
        !source.slice(line.from, node.from).trim() && !source.slice(node.to, last.to).trim();

      ranges.push(
        ownLines
          ? { from: line.from, to: Math.min(last.to + 1, source.length) }
          : { from: node.from, to: node.to },
      );
    },
  });

  return ranges;
}

const hiddenRanges = StateField.define<readonly HiddenRange[]>({
  create: openHiddenRanges,
  update(ranges, tr) {
    return tr.docChanged
      ? ranges.map(({ from, to }) => ({
          from: tr.changes.mapPos(from, 1),
          to: tr.changes.mapPos(to, -1),
        }))
      : ranges;
  },
});

function touchesHiddenText(tr: Transaction) {
  const ranges = tr.startState.field(hiddenRanges);
  let blocked = false;

  tr.changes.iterChangedRanges((from, to) => {
    blocked ||= ranges.some(
      (hidden) =>
        from < hidden.to && (to > hidden.from || (from === to && from === 0 && hidden.from === 0)),
    );
  });

  return blocked;
}

function hide(state: EditorState, from: number, to: number) {
  return Decoration.replace({
    block: state.doc.lineAt(from).number !== state.doc.lineAt(to).number,
  }).range(from, to);
}

function formattedRanges(state: EditorState, fallbackTitle: string | undefined) {
  const hidden = state.field(hiddenRanges);
  const decorations: Range<Decoration>[] = [];
  let firstVisible = 0;

  for (const { from, to } of hidden) {
    decorations.push(hide(state, from, to));

    if (from === firstVisible) {
      firstVisible = to;
    }
  }

  if (fallbackTitle) {
    decorations.push(
      Decoration.widget({ widget: new NoteTitle(fallbackTitle), block: true, side: -1 }).range(
        firstVisible,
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
    state.field(hiddenRanges).map(({ from, to }) => hide(state, from, to)),
    true,
  );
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
    hiddenRanges,
    projection,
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
  let position = 0;

  for (const { from, to } of state.field(hiddenRanges)) {
    if (from !== position) {
      break;
    }

    position = to;
  }

  // Put the caret after the opening ATX marker when the note starts with a heading.
  const text = state.doc.lineAt(position).text.slice(position - state.doc.lineAt(position).from);

  return position + (/^#{1,6}[ \t]+/.exec(text)?.[0].length ?? 0);
}
