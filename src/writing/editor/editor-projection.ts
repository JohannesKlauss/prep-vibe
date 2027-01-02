import {
  noteParentWidget,
  type MountNoteParent,
} from "../../campaign/note-parents/editor-note-parent";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  countColumn,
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
  type ListItem,
  type TaskMarker,
  type PfmProjection,
  type SourceRange,
} from "../../authoring/pfm/pfm";
import { isHistoryTransaction } from "./editor-commands";
import { editableSelection } from "./editor-selection";
import { Option } from "byenull";
import { suppressStatTitle } from "../../authoring/blocks/pfm-block-catalog";
import { noteLinkDataAttributes } from "../../authoring/note-links/note-destination";
import type { NotePath } from "../../workspace/campaign-workspace";
import {
  range,
  visibleInlineEnd,
  visibleInlineStart,
  type InlineSpan,
} from "../../authoring/pfm/pfm-tree";
import {
  completeLinkDeletions,
  noteContext,
  pfmDocument,
  readPfmDocument,
  readPfmProjection,
  touchesHiddenText,
} from "./editor-pfm-state";
import { separateOrphanedAnchors } from "../../authoring/blocks/editor-blocks";
import { fieldNavigation, selectionForFieldBoundaryDeletion } from "./editor-field-navigation";
import { moveVerticallyThroughFields } from "./editor-field-rows";
import { structuredFields } from "../../authoring/pfm/pfm-field-positions";
import type { ReferenceBlock } from "../../authoring/pfm/pfm-tree";
import { noteTitleWidget, type MountNoteTitle } from "./editor-note-title";

export const blockedEdit = StateEffect.define<null>();

class HeadingPlaceholder extends WidgetType {
  constructor(private readonly level: number) {
    super();
  }

  eq(other: HeadingPlaceholder) {
    return this.level === other.level;
  }

  toDOM(view: EditorView) {
    const label = view.dom.ownerDocument.createElement("span");
    label.className = "note-heading-placeholder";
    label.textContent = `Heading ${this.level}`;

    return label;
  }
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
  mountNoteTitle?: MountNoteTitle;
  mountNoteParent?: MountNoteParent;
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
const orderedListMarker = Decoration.mark({ class: "note-list-marker" });

export function touchesSelection(selection: SelectionRange, range: SourceRange) {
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

function listPrefixLayout(
  prefix: SourceRange,
  className: string,
  markerWidth: string,
  spaces: number,
) {
  return [
    Decoration.line({
      class: className,
      attributes: { style: `--note-list-prefix-width: calc(${markerWidth} + ${spaces} * 0.25em);` },
    }).range(prefix.fromUtf16),
    // Include the replacement widget when the marker starts at the line boundary.
    Decoration.mark({ class: "note-list-prefix", inclusiveStart: true }).range(
      prefix.fromUtf16,
      prefix.toUtf16,
    ),
  ];
}

function listPrefixDecorations(
  state: EditorState,
  { marker: { fromUtf16, toUtf16 }, ordered }: ListItem,
) {
  const { from } = state.doc.lineAt(fromUtf16);
  const markerLength = state.sliceDoc(fromUtf16, toUtf16).trimEnd().length;
  const spaces = countColumn(state.sliceDoc(from, toUtf16), state.tabSize) - markerLength;
  const markerWidth = ordered ? `${markerLength - 1}ch + 0.4em` : "0.6em";

  return [
    ...listPrefixLayout(
      range(from, toUtf16),
      ordered ? "note-ordered-list-line" : "note-bullet-line",
      markerWidth,
      spaces,
    ),
    ordered
      ? orderedListMarker.range(fromUtf16, toUtf16)
      : Decoration.replace({ widget: listBullet }).range(fromUtf16, fromUtf16 + 1),
  ];
}

function listDecorations(state: EditorState, block: ListItem, toggleTask?: ToggleTask) {
  const { fromUtf16 } = block.marker;
  const { task } = block;

  if (!task) {
    return listPrefixDecorations(state, block);
  }

  const line = state.doc.lineAt(fromUtf16);
  const markerEnd = task.range.toUtf16;
  const gap = /^[ \t]*/.exec(state.sliceDoc(markerEnd, line.to))?.[0] ?? "";
  const prefixEnd = markerEnd + gap.length;
  const spaces = countColumn(state.sliceDoc(line.from, fromUtf16) + gap, state.tabSize);

  const decorations = [
    ...listPrefixLayout(
      range(line.from, prefixEnd),
      "note-task-line",
      "var(--note-task-checkbox-size)",
      spaces,
    ),
    Decoration.replace({ widget: new TaskCheckbox(task, toggleTask) }).range(fromUtf16, markerEnd),
  ];

  if (task.checked && prefixEnd < block.range.toUtf16) {
    decorations.push(
      Decoration.mark({ class: "note-task-complete" }).range(prefixEnd, block.range.toUtf16),
    );
  }

  return decorations;
}

function structuredLists(projection: PfmProjection) {
  const fieldLists = new Set<number>();

  for (const { value } of projection.directives) {
    const fields = structuredFields(value);

    if (fields) {
      fieldLists.add(fields.list.fromUtf16);
    }
  }

  return fieldLists;
}

function titleDecorations(
  state: EditorState,
  {
    mountNoteTitle,
    mountNoteParent,
  }: Pick<BlockEditorActions, "mountNoteTitle" | "mountNoteParent"> = {},
) {
  const decorations: Range<Decoration>[] = [];
  const { visibleStart } = readPfmDocument(state).protection;

  if (mountNoteTitle) {
    decorations.push(noteTitleWidget(mountNoteTitle, visibleStart));
  }

  if (mountNoteParent) {
    decorations.push(noteParentWidget(mountNoteParent, visibleStart, false));
  }

  return decorations;
}

function blockDecorations(state: EditorState, toggleTask?: ToggleTask) {
  const projection = readPfmProjection(state);

  const decorations = projection.draftOrderedMarkers.map(({ fromUtf16, toUtf16 }) =>
    orderedListMarker.range(fromUtf16, toUtf16),
  );

  const fieldLists = structuredLists(projection);

  for (const block of projection.blocks) {
    if (block.kind === "list-item") {
      if (!fieldLists.has(block.listFrom)) {
        decorations.push(...listDecorations(state, block, toggleTask));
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

    if (block.content.fromUtf16 === block.content.toUtf16) {
      decorations.push(
        Decoration.widget({ widget: new HeadingPlaceholder(block.level), side: 1 }).range(
          block.content.fromUtf16,
        ),
      );
    }
  }

  return decorations;
}

const inlineStyles = {
  strong: { class: "note-bold", tagName: "strong" },
  emphasis: { class: "note-italic", tagName: "em" },
  code: { class: "note-code", tagName: "code" },
};

const fieldLabelStyle = { class: "note-field-label", tagName: "strong" };

function fieldLabelEnds(projection: PfmProjection) {
  const ends = new Map<number, number>();

  for (const { value } of projection.directives) {
    for (const { label } of structuredFields(value)?.rows ?? []) {
      ends.set(label.fromUtf16, label.toUtf16);
    }
  }

  return ends;
}

function inlineStyle(
  span: PfmProjection["inline"][number],
  labels: ReadonlyMap<number, number>,
  path: NotePath | undefined,
): Parameters<typeof Decoration.mark>[0] {
  const { kind, content } = span;

  if (kind === "link") {
    const attributes = { role: "link", ...noteLinkDataAttributes(path, span.target) };

    return {
      class: "note-link",
      attributes:
        span.target.kind === "inert" ? { ...attributes, "aria-disabled": "true" } : attributes,
    };
  }

  return kind === "strong" && labels.get(content.fromUtf16) === content.toUtf16
    ? fieldLabelStyle
    : inlineStyles[kind];
}

function inlineDecorations(state: EditorState, projection: PfmProjection) {
  const labels = fieldLabelEnds(projection);
  const path = state.facet(noteContext)?.path;

  return projection.inline.flatMap((span) => {
    const { content } = span;
    const style = inlineStyle(span, labels, path);

    return [
      Decoration.mark(style).range(content.fromUtf16, content.toUtf16),
      ...inlineDelimiters(span).map(({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16)),
    ];
  });
}

function fieldDecorations(state: EditorState, value: ReferenceBlock) {
  const decorations: Range<Decoration>[] = [];

  if (value.reference.kind !== "fields") {
    return decorations;
  }

  let previous: number | undefined;

  for (const { labelMarkup, label, value: content } of value.reference.rows) {
    const line = state.doc.lineAt(label.fromUtf16);
    const from = value.kind === "stat-sheet" && previous !== undefined ? previous : line.from;

    if (from < labelMarkup.fromUtf16) {
      // Hide the list prefix, and join stat rows into a wrapping line of editable pairs.
      decorations.push(Decoration.replace({}).range(from, labelMarkup.fromUtf16));
    }

    decorations.push(
      Decoration.mark({ class: "note-field" }).range(label.fromUtf16, content.toUtf16),
      Decoration.mark({ class: "note-field-value" }).range(content.fromUtf16, content.toUtf16),
    );

    previous = line.to;
  }

  return decorations;
}

function fieldButton(
  state: EditorState,
  directive: PfmProjection["directives"][number],
  addField: BlockEditorActions["addField"],
) {
  const { value } = directive;

  if (!("reference" in value) || value.reference.kind === "markdown") {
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

  if (showsAuthoredTitle(directive, mode, label)) {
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

function directiveDisplayLabel(
  value: PfmProjection["directives"][number]["value"],
  noteTitle?: string,
) {
  if (suppressStatTitle(value, noteTitle)) {
    return "Stat sheet";
  }

  return value.kind === "npc-stat-block" ? `NPC · ${value.label}` : value.label;
}

function showsAuthoredTitle(
  { value }: PfmProjection["directives"][number],
  mode: ReturnType<typeof titleSelectionMode>,
  label: string,
) {
  return "body" in value && (mode === "title" || (mode === "outside" && label === value.label));
}

function directiveWidgetLine(state: EditorState, position: number) {
  const { from } = state.doc.lineAt(position);
  const noteTitle = state.facet(noteContext)?.title;

  return readPfmProjection(state).directives.some((directive) => {
    const { opening, closing, value } = directive;

    if (opening.fromUtf16 === from) {
      const mode = titleSelectionMode(state.selection.main, directive);
      const label = directiveDisplayLabel(value, noteTitle);

      return mode === "outside" && !showsAuthoredTitle(directive, mode, label);
    }

    return Option.isSome(closing) && closing.value.fromUtf16 === from;
  });
}

export function moveBetweenEditableRows(view: EditorView, forward: boolean) {
  const { state } = view;
  const { main, ranges } = state.selection;

  if (ranges.length !== 1 || !main.empty) return false;

  let next = moveVerticallyThroughFields(view, main, forward);

  while (directiveWidgetLine(state, next.head)) {
    const moved = moveVerticallyThroughFields(view, next, forward);

    if (moved.head === next.head) return true;

    next = moved;
  }

  const { visibleStart } = readPfmDocument(state).protection;

  if (next.head < visibleStart) {
    next = EditorSelection.cursor(visibleStart, 1, undefined, next.goalColumn);
  }

  if (next.eq(main, true)) return true;

  view.dispatch({
    selection: EditorSelection.create([next]),
    scrollIntoView: true,
    userEvent: "select",
  });

  return true;
}

function directiveDecorations(
  state: EditorState,
  directive: PfmProjection["directives"][number],
  noteTitle?: string,
) {
  const { opening, closing, body, value } = directive;

  if (value.kind === "note-embed" || value.kind === "random-table") {
    return [];
  }

  const selection = state.selection.main;
  const rich = "body" in value;

  const label = directiveDisplayLabel(value, noteTitle);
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

  if ("reference" in value) {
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

function directiveHiddenSpans(
  projection: PfmProjection,
  selection: SelectionRange,
  noteTitle?: string,
) {
  return projection.directives.flatMap((directive) => {
    const { opening, closing, title, value } = directive;
    const mode = titleSelectionMode(selection, directive);

    const header = showsAuthoredTitle(directive, mode, directiveDisplayLabel(value, noteTitle))
      ? [range(opening.fromUtf16, title.fromUtf16), range(title.toUtf16, opening.toUtf16)]
      : [opening];

    return Option.isSome(closing) ? [...header, closing.value] : header;
  });
}

function formattedDecorations(
  state: EditorState,
  fallbackTitle: string | undefined,
  actions?: BlockEditorActions,
) {
  const projection = readPfmProjection(state);
  const hidden = projection.protected;
  const noteTitle = state.facet(noteContext)?.title ?? fallbackTitle;

  const { toggleTask } = actions ?? {};

  const decorations = [
    ...blockDecorations(state, toggleTask),
    ...inlineDecorations(state, projection),
    ...projection.escapes.map(({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16)),
  ];

  const selection = state.selection.main;

  const blockedSpans = directiveHiddenSpans(projection, selection, noteTitle);

  // Keep the inline projection inside editable titles and suppress it under widgets or raw syntax.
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
    projected.push(...directiveDecorations(state, directive, noteTitle));
  }

  projected.push(...titleDecorations(state, actions), ...fieldButtons(state, projection, actions));

  return Decoration.set(projected, true);
}

function inlineDelimiters(span: InlineSpan) {
  return [
    range(span.range.fromUtf16, span.content.fromUtf16),
    range(span.content.toUtf16, span.range.toUtf16),
  ];
}

function insideLinkLabel(projection: PfmProjection) {
  const links = projection.inline.filter((span) => span.kind === "link");

  return (span: SourceRange) =>
    links.some(
      ({ content }) => content.fromUtf16 <= span.fromUtf16 && span.toUtf16 <= content.toUtf16,
    );
}

function concealedLinkRanges(projection: PfmProjection) {
  const insideLink = insideLinkLabel(projection);

  const inline = projection.inline
    .filter((span) => span.kind === "link" || insideLink(span.range))
    .flatMap(inlineDelimiters);

  return [...inline, ...projection.escapes.filter(insideLink)];
}

function atomicHiddenRanges(state: EditorState): DecorationSet {
  const { protection, projection } = readPfmDocument(state);

  const ranges = [...protection.ranges, ...concealedLinkRanges(projection)].map(
    ({ fromUtf16, toUtf16 }) => hide(state, fromUtf16, toUtf16),
  );

  return Decoration.set(ranges, true);
}

function linkDeletionBoundaries(projection: PfmProjection, forward: boolean) {
  const links = projection.inline.filter((span) => span.kind === "link");

  const linkBoundaries = links.flatMap(({ content, range }) =>
    forward
      ? [
          [visibleInlineEnd(projection, content), range.toUtf16],
          [range.fromUtf16, visibleInlineStart(projection, content)],
        ]
      : [
          [visibleInlineStart(projection, content), range.fromUtf16],
          [range.toUtf16, visibleInlineEnd(projection, content)],
        ],
  );

  return [...linkBoundaries, ...deletionBoundaries(concealedLinkRanges(projection), forward)];
}

function deletionBoundaries(ranges: SourceRange[], forward: boolean) {
  return ranges.map(({ fromUtf16, toUtf16 }) =>
    forward ? [fromUtf16, toUtf16] : [toUtf16, fromUtf16],
  );
}

function skipLinkBoundaries(head: number, boundaries: number[][]) {
  let target = head;
  let next = boundaries.find(([from, to]) => from === target && to !== target)?.[1];

  while (next !== undefined) {
    target = next;
    next = boundaries.find(([from, to]) => from === target && to !== target)?.[1];
  }

  return target;
}

export function movePastLinkForDeletion(view: EditorView, forward: boolean) {
  const { selection } = view.state;

  if (selection.ranges.length !== 1 || !selection.main.empty) return false;

  const head = selection.main.head;
  const projection = readPfmProjection(view.state);
  const linkBoundaries = linkDeletionBoundaries(projection, forward);
  const pastLink = skipLinkBoundaries(head, linkBoundaries);

  if (pastLink === head) return false;

  // Only skip formatting outside links once deletion has crossed concealed link syntax.
  const inlineBoundaries = deletionBoundaries(projection.inline.flatMap(inlineDelimiters), forward);
  const target = skipLinkBoundaries(pastLink, [...linkBoundaries, ...inlineBoundaries]);
  view.dispatch({ selection: { anchor: target } });

  return deleteEscapedCharacter(view, forward, projection.escapes);
}

function escapeAtDeletionBoundary(
  view: EditorView,
  forward: boolean,
  head: number,
  escape: SourceRange,
) {
  const character = view.state.sliceDoc(escape.toUtf16, escape.toUtf16 + 2);
  const length = Array.from(character)[0]?.length ?? 0;
  const end = escape.toUtf16 + length;

  const matches = forward ? [escape.fromUtf16, escape.toUtf16].includes(head) : head === end;

  return matches ? { from: escape.fromUtf16, to: end } : undefined;
}

function deleteEscapedCharacter(
  view: EditorView,
  forward: boolean,
  escapes: readonly SourceRange[],
) {
  const head = view.state.selection.main.head;

  for (const escape of escapes) {
    const changes = escapeAtDeletionBoundary(view, forward, head, escape);

    if (changes) {
      view.dispatch({
        changes,
        userEvent: forward ? "delete.forward" : "delete.backward",
        scrollIntoView: true,
      });

      return true;
    }
  }

  return false;
}

export function deleteEscapedLinkCharacter(view: EditorView, forward: boolean) {
  const { selection } = view.state;

  if (selection.ranges.length !== 1 || !selection.main.empty) return false;

  const projection = readPfmProjection(view.state);

  return deleteEscapedCharacter(
    view,
    forward,
    projection.escapes.filter(insideLinkLabel(projection)),
  );
}

export function movePastLinkForEnter(view: EditorView) {
  const { selection } = view.state;

  if (selection.ranges.length !== 1 || !selection.main.empty) return false;

  const projection = readPfmProjection(view.state);

  const link = projection.inline.find(
    (span) =>
      span.kind === "link" && visibleInlineEnd(projection, span.content) === selection.main.head,
  );

  if (link) view.dispatch({ selection: { anchor: link.range.toUtf16 } });

  return false;
}

function visibleSelection(state: EditorState): SelectionRange {
  const selection = state.selection.main;
  const { protection } = readPfmDocument(state);
  const anchor = protection.visibleEndpoint(selection.anchor);
  const head = protection.visibleEndpoint(selection.head);

  return anchor === selection.anchor && head === selection.head
    ? selection
    : EditorSelection.range(anchor, head);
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

function filterProtectedEdit(tr: Transaction) {
  if (!tr.docChanged) {
    return tr;
  }

  if (isHistoryTransaction(tr)) {
    return tr;
  }

  const fieldSelection = selectionForFieldBoundaryDeletion(tr);

  if (fieldSelection) {
    return { selection: fieldSelection, scrollIntoView: true };
  }

  tr = completeLinkDeletions(tr);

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
    editableSelection,
    fieldNavigation,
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
