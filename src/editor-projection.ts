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
  type ListItem,
  type NoteContext,
  type TaskMarker,
  type PfmDocument,
  type PfmProjection,
  type SourceRange,
} from "./pfm";
import { Option } from "byenull";
import { suppressStatTitle } from "./pfm-block-catalog";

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
  constructor(
    private readonly text: string,
    private readonly sourceTitle?: SourceRange,
  ) {
    super();
  }

  eq(other: DirectiveLabel) {
    return (
      other.text === this.text &&
      other.sourceTitle?.fromUtf16 === this.sourceTitle?.fromUtf16 &&
      other.sourceTitle?.toUtf16 === this.sourceTitle?.toUtf16
    );
  }

  toDOM(view: EditorView) {
    const label = view.dom.ownerDocument.createElement("span");
    label.className = "note-directive-label";
    label.textContent = this.text;

    const title = this.sourceTitle;

    if (title) {
      label.addEventListener("mousedown", (event) => {
        if (event.button !== 0) {
          return;
        }

        event.preventDefault();
        view.dispatch({ selection: EditorSelection.cursor(title.toUtf16, -1) });
        view.focus();
      });
    }

    return label;
  }
}

type BlockEditorActions = {
  toggleTask: ToggleTask;
  addField: (view: EditorView, openingFrom: number) => boolean;
};

class AddFieldButton extends WidgetType {
  constructor(
    private readonly title: string,
    private readonly openingFrom: number,
    private readonly addField: BlockEditorActions["addField"],
  ) {
    super();
  }

  eq(other: AddFieldButton) {
    return (
      this.title === other.title &&
      this.openingFrom === other.openingFrom &&
      this.addField === other.addField
    );
  }

  toDOM(view: EditorView) {
    const document = view.dom.ownerDocument;
    const header = document.createElement("div");
    header.className = "note-field-action";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Add field";
    button.setAttribute("aria-label", `Add field to ${this.title}`);
    button.addEventListener("click", () => this.addField(view, this.openingFrom));
    header.append(button);

    return header;
  }
}

type ToggleTask = (from: number) => boolean;

class TaskCheckbox extends WidgetType {
  constructor(
    private readonly task: TaskMarker,
    private readonly toggle?: ToggleTask,
  ) {
    super();
  }

  eq(other: TaskCheckbox) {
    return (
      this.task.range.fromUtf16 === other.task.range.fromUtf16 &&
      this.task.checked === other.task.checked &&
      this.toggle === other.toggle
    );
  }

  toDOM(view: EditorView) {
    const checkbox = view.dom.ownerDocument.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "note-task-checkbox";
    checkbox.checked = this.task.checked;
    checkbox.disabled = !this.toggle;
    checkbox.dataset.marker = String(this.task.range.fromUtf16);
    checkbox.setAttribute("aria-label", "Task completed");
    checkbox.addEventListener("click", (event) => {
      event.preventDefault();
      const focused = view.root.activeElement === checkbox;

      if (!this.toggle?.(this.task.range.fromUtf16)) {
        return;
      }

      if (focused && event.detail === 0) {
        view.dom
          .querySelector<HTMLInputElement>(`input[data-marker="${this.task.range.fromUtf16}"]`)
          ?.focus({ preventScroll: true });

        return;
      }

      view.focus();
    });

    return checkbox;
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

function titleSelectionMode(
  selection: SelectionRange,
  { title, opening }: PfmProjection["directives"][number],
) {
  if (title.fromUtf16 <= selection.from && selection.to <= title.toUtf16) {
    return "title";
  }

  return touchesSelection(selection, opening) ? "source" : "outside";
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

function listDecorations(block: ListItem, toggleTask?: ToggleTask) {
  const { fromUtf16 } = block.marker;
  const { task } = block;

  if (!task) {
    return [
      block.ordered
        ? Decoration.mark({ class: "note-list-marker" }).range(fromUtf16, block.marker.toUtf16)
        : Decoration.replace({ widget: listBullet }).range(fromUtf16, fromUtf16 + 1),
    ];
  }

  const decorations = [
    Decoration.replace({ widget: new TaskCheckbox(task, toggleTask) }).range(
      fromUtf16,
      task.range.toUtf16,
    ),
  ];

  if (task.checked && task.range.toUtf16 < block.range.toUtf16) {
    decorations.push(
      Decoration.mark({ class: "note-task-complete" }).range(
        task.range.toUtf16,
        block.range.toUtf16,
      ),
    );
  }

  return decorations;
}

function structuredLists(projection: PfmProjection) {
  const fieldLists = new Set<number>();

  for (const { value } of projection.directives) {
    if ("fields" in value && Option.isSome(value.fieldList)) {
      fieldLists.add(value.fieldList.value.fromUtf16);
    }
  }

  return fieldLists;
}

function blockDecorations(
  state: EditorState,
  projection: PfmProjection,
  fallbackTitle?: string,
  toggleTask?: ToggleTask,
) {
  const decorations: Range<Decoration>[] = [];

  if (fallbackTitle && !hasLeadingHeading(state, projection)) {
    decorations.push(
      Decoration.widget({ widget: new NoteTitle(fallbackTitle), block: true, side: -1 }).range(
        readPfmDocument(state).protection.visibleStart,
      ),
    );
  }

  const fieldLists = structuredLists(projection);

  for (const block of projection.blocks) {
    if (block.kind === "list-item") {
      if (!fieldLists.has(block.listFrom)) {
        decorations.push(...listDecorations(block, toggleTask));
      }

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
  link: { class: "note-link", attributes: { role: "link", "aria-disabled": "true" } },
};

const fieldLabelStyle = { class: "note-field-label", tagName: "strong" };

function fieldLabelEnds(projection: PfmProjection) {
  const ends = new Map<number, number>();

  for (const { value } of projection.directives) {
    if (!("fields" in value) || Option.isNone(value.fields)) {
      continue;
    }

    for (const { label } of value.fields.value) {
      ends.set(label.fromUtf16, label.toUtf16);
    }
  }

  return ends;
}

function inlineDecorations(state: EditorState, projection: PfmProjection) {
  const labels = fieldLabelEnds(projection);

  return projection.inline.flatMap(({ kind, range, content }) => {
    const label = kind === "strong" && labels.get(content.fromUtf16) === content.toUtf16;

    return [
      Decoration.mark(label ? fieldLabelStyle : inlineStyles[kind]).range(
        content.fromUtf16,
        content.toUtf16,
      ),
      hide(state, range.fromUtf16, content.fromUtf16),
      hide(state, content.toUtf16, range.toUtf16),
    ];
  });
}

function fieldDecorations(
  state: EditorState,
  value: Extract<PfmProjection["directives"][number]["value"], { fields: object }>,
) {
  const decorations: Range<Decoration>[] = [];

  if (Option.isNone(value.fields)) {
    return decorations;
  }

  let previous: number | undefined;

  for (const { label, value: content } of value.fields.value) {
    const line = state.doc.lineAt(label.fromUtf16);
    const from = value.kind === "stat-sheet" && previous !== undefined ? previous : line.from;

    if (from < label.fromUtf16 - 1) {
      // Hide the list prefix, and join stat rows into a wrapping line of editable pairs.
      decorations.push(Decoration.replace({}).range(from, label.fromUtf16 - 1));
    }

    decorations.push(
      Decoration.mark({ class: "note-field" }).range(label.fromUtf16, content.toUtf16),
      Decoration.mark({ class: "note-field-value" }).range(content.fromUtf16, content.toUtf16),
    );

    previous = line.to;
  }

  return decorations;
}

export function editableFieldRows(
  state: EditorState,
  value: PfmProjection["directives"][number]["value"],
) {
  if (!("fields" in value)) {
    return undefined;
  }

  if (Option.isSome(value.fields)) {
    return value.fields.value;
  }

  return state.sliceDoc(value.body.fromUtf16, value.body.toUtf16).trim() ? undefined : [];
}

function fieldButton(
  state: EditorState,
  directive: PfmProjection["directives"][number],
  addField: BlockEditorActions["addField"],
) {
  if (!editableFieldRows(state, directive.value)) {
    return [];
  }

  const from = state.doc.lineAt(directive.opening.fromUtf16).from;
  const widget = new AddFieldButton(directive.value.label, directive.opening.fromUtf16, addField);

  return [
    Decoration.widget({ widget, block: true, side: -1 }).range(from),
    Decoration.line({ class: "note-field-heading" }).range(from),
  ];
}

function fieldButtons(state: EditorState, projection: PfmProjection, actions?: BlockEditorActions) {
  if (!actions) {
    return [];
  }

  return projection.directives.flatMap((directive) =>
    fieldButton(state, directive, actions.addField),
  );
}

function directiveTitleDecorations(
  state: EditorState,
  directive: PfmProjection["directives"][number],
  label: string,
) {
  const { opening, title, value } = directive;
  const mode = titleSelectionMode(state.selection.main, directive);

  if ("body" in value && (mode === "title" || (mode === "outside" && label === value.label))) {
    return [
      hide(state, opening.fromUtf16, title.fromUtf16),
      Decoration.mark({ class: "note-directive-label" }).range(title.fromUtf16, title.toUtf16),
      hide(state, title.toUtf16, opening.toUtf16),
    ];
  }

  return mode === "outside"
    ? [
        Decoration.replace({
          widget: new DirectiveLabel(label, "body" in value ? title : undefined),
        }).range(opening.fromUtf16, opening.toUtf16),
      ]
    : [];
}

function directiveDecorations(
  state: EditorState,
  directive: PfmProjection["directives"][number],
  noteTitle?: string,
) {
  const { opening, closing, body, value } = directive;
  const selection = state.selection.main;
  const rich = "body" in value;

  const label = suppressStatTitle(value, noteTitle)
    ? "Stat sheet"
    : value.kind === "npc-stat-block"
      ? `NPC · ${value.label}`
      : value.label;

  const decorations = directiveTitleDecorations(state, directive, label);
  const openLine = state.doc.lineAt(opening.fromUtf16);

  const endLine = state.doc.lineAt(
    Option.isSome(closing) ? closing.value.fromUtf16 : opening.fromUtf16,
  );

  if (rich) {
    richDirectiveLines(state, decorations, value.kind, openLine.number, endLine.number);
  } else {
    for (let number = openLine.number; number <= endLine.number; number += 1) {
      decorations.push(
        Decoration.line({ class: `note-directive note-directive-${value.kind}` }).range(
          state.doc.line(number).from,
        ),
      );
    }
  }

  if ("fields" in value) {
    decorations.push(...fieldDecorations(state, value));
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

function richDirectiveLines(
  state: EditorState,
  decorations: Range<Decoration>[],
  kind: string,
  opening: number,
  closing: number,
) {
  let first = opening + 1;
  let last = closing - 1;

  while (first <= last && !state.doc.line(first).text.trim()) {
    first += 1;
  }

  while (last >= first && !state.doc.line(last).text.trim()) {
    last -= 1;
  }

  for (let number = opening; number <= closing; number += 1) {
    const line = state.doc.line(number);

    const selected = touchesSelection(state.selection.main, {
      fromUtf16: line.from,
      toUtf16: line.to,
    });

    const outsideBody = number < first || number > last;
    let className = `note-rich note-rich-${kind}`;

    if (number === opening) {
      className += " note-rich-opening";
    } else if (outsideBody && !selected) {
      className += " note-rich-padding";
    }

    if (number === closing) {
      className += " note-rich-closing";
    }

    const heading = number === opening ? { role: "heading", "aria-level": "2" } : undefined;
    decorations.push(Decoration.line({ class: className, attributes: heading }).range(line.from));
  }
}

function formattedDecorations(
  state: EditorState,
  fallbackTitle: string | undefined,
  actions?: BlockEditorActions,
) {
  const projection = readPfmProjection(state);
  const hidden = projection.protected;

  const decorations = [
    ...blockDecorations(state, projection, fallbackTitle, actions?.toggleTask),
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
    projected.push(
      ...directiveDecorations(state, directive, requiredContext(state).title ?? fallbackTitle),
    );
  }

  projected.push(...fieldButtons(state, projection, actions));

  return Decoration.set(projected, true);
}

function atomicHiddenRanges(state: EditorState): DecorationSet {
  const { projection, protection } = readPfmDocument(state);
  const ranges = protection.ranges.map(({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16));

  const inlineStarts = new Map(
    projection.inline.map(({ range, content }) => [range.fromUtf16, content.fromUtf16]),
  );

  for (const { value } of projection.directives) {
    for (const row of editableFieldRows(state, value) ?? []) {
      // The trailing colon and Markdown delimiter share the visual gap before the value.
      const start = inlineStarts.get(row.value.fromUtf16) ?? row.value.fromUtf16;
      ranges.push(hide(state, row.label.toUtf16 - 1, start));
    }
  }

  return Decoration.set(ranges, true);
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
  const { doc } = tr.startState;

  const differentLines =
    doc.lineAt(before.from).number !== doc.lineAt(after.from).number ||
    doc.lineAt(before.to).number !== doc.lineAt(after.to).number;

  return readPfmProjection(tr.startState).directives.some((directive) => {
    const { range, closing } = directive;

    const changesVisibility = (span: SourceRange) =>
      touchesSelection(before, span) !== touchesSelection(after, span);

    const openingChanged =
      titleSelectionMode(before, directive) !== titleSelectionMode(after, directive);

    const closingChanged = Option.isSome(closing) && changesVisibility(closing.value);

    const bodyChanged =
      differentLines && (touchesSelection(before, range) || touchesSelection(after, range));

    return openingChanged || closingChanged || bodyChanged;
  });
}

function separateOrphanedAnchors(tr: Transaction) {
  const ends = new Map<number, number>();

  for (const { anchor, range } of readPfmProjection(tr.startState).targets) {
    if (Option.isSome(anchor)) {
      ends.set(range.fromUtf16, range.toUtf16);
    }
  }

  const separators: { from: number; insert: string }[] = [];

  if (!ends.size) {
    return separators;
  }

  tr.changes.iterChanges((from, to, after, _toAfter, insert) => {
    if (insert.length || to < (ends.get(from) ?? Infinity)) {
      return;
    }

    const remaining = tr.newDoc.lineAt(after);

    if (remaining.text.trim() || remaining.to === tr.newDoc.length) {
      separators.push({ from: after, insert: "\n" });
    }
  });

  return separators;
}

function filterProtectedEdit(tr: Transaction) {
  if (!tr.docChanged) {
    return tr;
  }

  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
    return tr;
  }

  if (touchesHiddenText(tr.startState, tr.changes)) {
    return { effects: blockedEdit.of(null) };
  }

  const separators = separateOrphanedAnchors(tr);

  return separators.length ? [tr, { changes: separators, sequential: true }] : tr;
}

export function formattedNote(fallbackTitle: string | undefined, actions?: BlockEditorActions) {
  const projection = StateField.define<DecorationSet>({
    create: (state) => formattedDecorations(state, fallbackTitle, actions),
    update(value, tr) {
      return tr.docChanged ||
        tr.startState.facet(noteContext) !== tr.state.facet(noteContext) ||
        directiveVisibilityChanged(tr)
        ? formattedDecorations(tr.state, fallbackTitle, actions)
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
    EditorView.atomicRanges.compute([pfmDocument], (state) => {
      const ranges = atomicHiddenRanges(state);

      return () => ranges;
    }),
    EditorState.transactionFilter.of(filterProtectedEdit),
  ];
}

export function firstVisiblePosition(state: EditorState) {
  const position = readPfmDocument(state).protection.visibleStart;
  const text = state.sliceDoc(position);
  const leading = /^(?:[ \t]*\n)*(?:#{1,6}[ \t]+)?/.exec(text);

  return position + (leading?.[0].length ?? 0);
}
