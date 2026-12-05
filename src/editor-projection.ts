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
import {
  projectPfm,
  type NoteContext,
  type PfmDocument,
  type PfmProjection,
  type SourceRange,
} from "./pfm";
import { Option } from "byenull";

const pfmDocument = StateField.define<PfmDocument>({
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

export function readPfmDocument(state: EditorState) {
  return state.field(pfmDocument);
}

export function readPfmProjection(state: EditorState) {
  return readPfmDocument(state).projection;
}

export function projectEditorChanges(state: EditorState, changes: ChangeSet) {
  return projectPfm(changes.apply(state.doc).toString(), requiredContext(state)).projection;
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

export function touchesHiddenText(state: EditorState, changes: ChangeSet) {
  const { protection } = readPfmDocument(state);
  let blocked = false;

  changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    blocked ||= protection.blocksEdit({ fromUtf16: from, toUtf16: to }, insert.line(1).length > 0);
  });

  return blocked;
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

function hasLeadingHeading(state: EditorState, projection: PfmProjection) {
  const firstHeading = projection.blocks.find((block) => block.kind === "heading");

  if (!firstHeading) {
    return false;
  }

  const titleStart = firstHeading.range.fromUtf16;

  const beforeTitle = projection.protected.reduce(
    (offset, { fromUtf16, toUtf16 }) =>
      fromUtf16 < titleStart && !state.sliceDoc(offset, fromUtf16).trim() ? toUtf16 : offset,
    0,
  );

  return !state.sliceDoc(beforeTitle, titleStart).trim();
}

function blockDecorations(state: EditorState, projection: PfmProjection, fallbackTitle?: string) {
  const decorations: Range<Decoration>[] = [];

  if (fallbackTitle && !hasLeadingHeading(state, projection)) {
    decorations.push(
      Decoration.widget({ widget: new NoteTitle(fallbackTitle), block: true, side: -1 }).range(
        readPfmDocument(state).protection.visibleStart,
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

  return decorations;
}

const inlineStyles = {
  strong: { class: "note-bold", tagName: "strong" },
  emphasis: { class: "note-italic", tagName: "em" },
  code: { class: "note-code", tagName: "code" },
};

function inlineDecorations(state: EditorState, projection: PfmProjection) {
  return projection.inline.flatMap((span) => {
    const { kind, range, content } = span;

    const style: Parameters<typeof Decoration.mark>[0] =
      kind === "link"
        ? {
            class: "note-link",
            attributes:
              span.target.kind === "campaign-note"
                ? { role: "link", "data-note-path": span.target.path }
                : { role: "link", "aria-disabled": "true" },
          }
        : inlineStyles[kind];

    return [
      Decoration.mark(style).range(content.fromUtf16, content.toUtf16),
      hide(state, range.fromUtf16, content.fromUtf16),
      hide(state, content.toUtf16, range.toUtf16),
    ];
  });
}

function directiveDecorations(
  state: EditorState,
  { opening, closing, body, value }: PfmProjection["directives"][number],
) {
  const decorations: Range<Decoration>[] = [];
  const selection = state.selection.main;
  const label = value.kind === "npc-stat-block" ? `NPC · ${value.label}` : value.label;
  const openLine = state.doc.lineAt(opening.fromUtf16);

  const endLine = state.doc.lineAt(
    Option.isSome(closing) ? closing.value.fromUtf16 : opening.fromUtf16,
  );

  for (let number = openLine.number; number <= endLine.number; number += 1) {
    decorations.push(
      Decoration.line({ class: `note-directive note-directive-${value.kind}` }).range(
        state.doc.line(number).from,
      ),
    );
  }

  if (!touchesSelection(selection, opening)) {
    decorations.push(
      Decoration.replace({ widget: new DirectiveLabel(label) }).range(
        opening.fromUtf16,
        opening.toUtf16,
      ),
    );
  }

  const hasBody = Option.isSome(body);

  if (hasBody && Option.isSome(closing)) {
    const { fromUtf16, toUtf16 } = closing.value;

    if (!touchesSelection(selection, closing.value)) {
      decorations.push(hide(state, fromUtf16, toUtf16));
    }
  }

  return decorations;
}

function formattedDecorations(state: EditorState, fallbackTitle: string | undefined) {
  const projection = readPfmProjection(state);
  const hidden = projection.protected;

  const decorations = [
    ...blockDecorations(state, projection, fallbackTitle),
    ...inlineDecorations(state, projection),
    ...projection.escapes.map(({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16)),
  ];

  const selection = state.selection.main;

  const blockedSpans = projection.directives.flatMap(({ opening, closing }) =>
    Option.isSome(closing) ? [opening, closing.value] : [opening],
  );

  // Header markups belong to their widgets. Drop inline decorations inside them.
  const projected = decorations.filter(
    ({ from, to }) => !blockedSpans.some((span) => span.fromUtf16 <= from && to <= span.toUtf16),
  );

  const widgetSpans = blockedSpans.filter((span) => !touchesSelection(selection, span));

  for (const range of hidden) {
    const covered = widgetSpans.some(
      (span) => span.fromUtf16 <= range.fromUtf16 && range.toUtf16 <= span.toUtf16,
    );

    if (!covered) {
      projected.push(hide(state, range.fromUtf16, range.toUtf16));
    }
  }

  for (const directive of projection.directives) {
    projected.push(...directiveDecorations(state, directive));
  }

  return Decoration.set(projected, true);
}

function atomicHiddenRanges(state: EditorState): DecorationSet {
  return Decoration.set(
    readPfmDocument(state).protection.ranges.map(({ fromUtf16, toUtf16 }) =>
      hide(state, fromUtf16, toUtf16),
    ),
    true,
  );
}

function visibleSelection(state: EditorState): SelectionRange {
  const { anchor, head } = state.selection.main;
  const { protection } = readPfmDocument(state);

  return EditorSelection.range(
    protection.visibleEndpoint(anchor),
    protection.visibleEndpoint(head),
  );
}

function projectedSelectionLayer(cursor: boolean) {
  return layer({
    above: cursor,
    class: cursor ? "projected-caret-layer" : "projected-selection-layer",
    update: (update) => update.selectionSet || update.geometryChanged || update.docChanged,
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
    pfmDocument,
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
      if (!tr.docChanged) {
        return tr;
      }

      if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
        return tr;
      }

      return touchesHiddenText(tr.startState, tr.changes) ? { effects: blockedEdit.of(null) } : tr;
    }),
  ];
}

export function firstVisiblePosition(state: EditorState) {
  const position = readPfmDocument(state).protection.visibleStart;
  const text = state.sliceDoc(position);
  const leading = /^(?:[ \t]*\n)*(?:#{1,6}[ \t]+)?/.exec(text);

  return position + (leading?.[0].length ?? 0);
}
