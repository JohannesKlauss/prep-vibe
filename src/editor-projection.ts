import {
  EditorSelection,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  type ChangeSet,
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
import { markerEnd, metadataEnd } from "./note-protection";
import { projectPfm, type NoteContext, type PfmProjection, type SourceRange } from "./pfm";
import { Option } from "byenull";

type Protection = { metadataEnd: number; ranges: readonly SourceRange[] };

const pfmProjection = StateField.define<PfmProjection>({
  create(state) {
    return projectPfm(state.sliceDoc(), requiredContext(state));
  },
  update(value, tr) {
    return tr.docChanged || tr.startState.facet(noteContext) !== tr.state.facet(noteContext)
      ? projectPfm(tr.newDoc.toString(), requiredContext(tr.state))
      : value;
  },
});

export const noteContext = Facet.define<NoteContext, NoteContext | undefined>({
  combine: (values) => values[0],
});

function requiredContext(state: EditorState) {
  const context = state.facet(noteContext);

  if (!context) {
    throw new Error("Missing campaign note context");
  }

  return context;
}

export function readPfmProjection(state: EditorState) {
  return state.field(pfmProjection);
}

export function projectEditorChanges(state: EditorState, changes: ChangeSet) {
  return projectPfm(changes.apply(state.doc).toString(), requiredContext(state));
}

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

function readProtection(state: EditorState): Protection {
  const source = state.sliceDoc();

  return {
    metadataEnd: markerEnd(source) || metadataEnd(source),
    ranges: readPfmProjection(state).protected,
  };
}

const protection = StateField.define<Protection>({
  create: readProtection,
  update(value, tr) {
    return tr.docChanged ? readProtection(tr.state) : value;
  },
});

export function touchesHiddenText(state: EditorState, changes: ChangeSet) {
  const { metadataEnd, ranges } = state.field(protection);
  const doc = state.doc;

  const needsDelimiterBreak =
    metadataEnd > 0 && metadataEnd === doc.length && doc.sliceString(doc.length - 1) !== "\n";

  let blocked = false;

  changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    blocked ||= ranges.some(
      (hidden) =>
        from < hidden.toUtf16 &&
        (to > hidden.fromUtf16 || (from === to && from === 0 && hidden.fromUtf16 === 0)),
    );
    blocked ||= needsDelimiterBreak && from === metadataEnd && insert.line(1).length > 0;
  });

  return blocked;
}

function visibleStart(ranges: readonly SourceRange[]) {
  let position = 0;

  for (const { fromUtf16, toUtf16 } of ranges) {
    if (fromUtf16 !== position) {
      break;
    }

    position = toUtf16;
  }

  return position;
}

function hide(state: EditorState, from: number, to: number) {
  return Decoration.replace({
    block: state.doc.lineAt(from).number !== state.doc.lineAt(to).number,
    inclusiveEnd: false,
  }).range(from, to);
}

class DirectiveLabel extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  eq(other: DirectiveLabel) {
    return other.text === this.text;
  }

  toDOM(view: EditorView) {
    const label = view.dom.ownerDocument.createElement("span");
    label.className = "note-directive-label";
    label.textContent = this.text;

    return label;
  }
}

class ListBullet extends WidgetType {
  toDOM(view: EditorView) {
    const bullet = view.dom.ownerDocument.createElement("span");
    bullet.className = "note-list-marker";
    bullet.textContent = "•";

    return bullet;
  }
}

const listBullet = new ListBullet();

function touchesSelection(selection: SelectionRange, range: SourceRange) {
  return selection.from <= range.toUtf16 && selection.to >= range.fromUtf16;
}

function formattedDecorations(state: EditorState, fallbackTitle: string | undefined) {
  const projection = readPfmProjection(state);
  const hidden = projection.protected;
  const decorations: Range<Decoration>[] = [];

  const firstHeading = projection.blocks.find((block) => block.kind === "heading");
  const titleStart = firstHeading?.range.fromUtf16 ?? 0;

  const beforeTitle = hidden.reduce(
    (offset, { fromUtf16, toUtf16 }) =>
      fromUtf16 < titleStart && !state.sliceDoc(offset, fromUtf16).trim() ? toUtf16 : offset,
    0,
  );

  const hasLeadingHeading = firstHeading && !state.sliceDoc(beforeTitle, titleStart).trim();

  if (fallbackTitle && !hasLeadingHeading) {
    decorations.push(
      Decoration.widget({ widget: new NoteTitle(fallbackTitle), block: true, side: -1 }).range(
        visibleStart(hidden),
      ),
    );
  }

  for (const block of projection.blocks) {
    if (block.kind === "list-item") {
      const { fromUtf16 } = block.marker;

      decorations.push(
        block.ordered
          ? Decoration.mark({ class: "note-list-marker" }).range(fromUtf16, block.marker.toUtf16)
          : Decoration.replace({ widget: listBullet }).range(fromUtf16, fromUtf16 + 1),
      );
      continue;
    }

    const level = String(block.level);
    const line = state.doc.lineAt(block.range.fromUtf16);
    decorations.push(
      Decoration.line({
        class: `note-heading note-h${level}`,
        attributes: { role: "heading", "aria-level": level },
      }).range(line.from),
    );

    if (block.range.fromUtf16 < block.content.fromUtf16) {
      decorations.push(hide(state, block.range.fromUtf16, block.content.fromUtf16));
    }
  }

  const styles = {
    strong: { class: "note-bold", tagName: "strong" },
    emphasis: { class: "note-italic", tagName: "em" },
    code: { class: "note-code", tagName: "code" },
    link: { class: "note-link", attributes: { role: "link", "aria-disabled": "true" } },
  };

  for (const span of projection.inline) {
    decorations.push(
      Decoration.mark(styles[span.kind]).range(span.content.fromUtf16, span.content.toUtf16),
      hide(state, span.range.fromUtf16, span.content.fromUtf16),
      hide(state, span.content.toUtf16, span.range.toUtf16),
    );
  }

  for (const escape of projection.escapes) {
    decorations.push(hide(state, escape.fromUtf16, escape.toUtf16));
  }

  const selection = state.selection.main;

  const blockedSpans = projection.directives.flatMap((directive) => {
    const closing = Option.isSome(directive.closing) ? [directive.closing.value] : [];

    return [directive.opening, ...closing];
  });

  // Header markups belong to their widgets. Drop inline decorations inside them.
  const projected = decorations.filter(
    ({ from, to }) => !blockedSpans.some((span) => span.fromUtf16 <= from && to <= span.toUtf16),
  );

  for (const range of hidden) {
    const covered = blockedSpans.some(
      (span) =>
        span.fromUtf16 <= range.fromUtf16 &&
        range.toUtf16 <= span.toUtf16 &&
        !touchesSelection(selection, span),
    );

    if (!covered) {
      projected.push(hide(state, range.fromUtf16, range.toUtf16));
    }
  }

  for (const directive of projection.directives) {
    const { opening, closing, body, value } = directive;
    const label = value.kind === "npc-stat-block" ? `NPC · ${value.label}` : value.label;
    const openLine = state.doc.lineAt(opening.fromUtf16);

    const endLine = state.doc.lineAt(
      Option.isSome(closing) ? closing.value.fromUtf16 : opening.fromUtf16,
    );

    for (let number = openLine.number; number <= endLine.number; number += 1) {
      projected.push(
        Decoration.line({ class: `note-directive note-directive-${value.kind}` }).range(
          state.doc.line(number).from,
        ),
      );
    }

    if (!touchesSelection(selection, opening)) {
      projected.push(
        Decoration.replace({ widget: new DirectiveLabel(label) }).range(
          opening.fromUtf16,
          opening.toUtf16,
        ),
      );
    }

    if (
      Option.isSome(body) &&
      Option.isSome(closing) &&
      !touchesSelection(selection, closing.value)
    ) {
      projected.push(hide(state, closing.value.fromUtf16, closing.value.toUtf16));
    }
  }

  return Decoration.set(projected, true);
}

function atomicHiddenRanges(state: EditorState): DecorationSet {
  return Decoration.set(
    state.field(protection).ranges.map(({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16)),
    true,
  );
}

function visibleEndpoint(position: number, ranges: readonly SourceRange[]) {
  const hidden = ranges.find(
    ({ fromUtf16, toUtf16 }) => fromUtf16 < position && position < toUtf16,
  );

  if (!hidden) {
    return position;
  }

  const { fromUtf16, toUtf16 } = hidden;

  return position - fromUtf16 < toUtf16 - position ? fromUtf16 : toUtf16;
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

function directiveVisibilityChanged(tr: Transaction) {
  if (!tr.selection) {
    return false;
  }

  const before = tr.startState.selection.main;
  const after = tr.newSelection.main;

  return readPfmProjection(tr.startState).directives.some(
    ({ opening, closing }) =>
      touchesSelection(before, opening) !== touchesSelection(after, opening) ||
      (Option.isSome(closing) &&
        touchesSelection(before, closing.value) !== touchesSelection(after, closing.value)),
  );
}

export function formattedNote(fallbackTitle: string | undefined) {
  const projection = StateField.define<DecorationSet>({
    create: (state) => formattedDecorations(state, fallbackTitle),
    update(value, tr) {
      return tr.docChanged || directiveVisibilityChanged(tr)
        ? formattedDecorations(tr.state, fallbackTitle)
        : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return [
    pfmProjection,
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
        touchesHiddenText(tr.startState, tr.changes)
      ) {
        return { effects: blockedEdit.of(null) };
      }

      return tr;
    }),
  ];
}

export function firstVisiblePosition(state: EditorState) {
  const position = visibleStart(state.field(protection).ranges);
  const text = state.sliceDoc(position);
  const leading = /^(?:[ \t]*\n)*(?:#{1,6}[ \t]+)?/.exec(text);

  return position + (leading?.[0].length ?? 0);
}
