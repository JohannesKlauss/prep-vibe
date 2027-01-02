import { isolateHistory } from "@codemirror/commands";
import {
  type ChangeSet,
  type ChangeSpec,
  type EditorState,
  type Line,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { LineEnding } from "../../workspace/campaign-workspace";
import { suppliedEndings } from "./editor-line-endings";
import { alignPastedLists } from "./editor-paste-lists";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-pfm-state";
import { planListChanges } from "./editor-lists";
import type { MenuFormatting } from "./editor-menu";
import type { PfmProjection, SourceRange } from "../../authoring/pfm/pfm";
import { serializeRichInline, type RichPaste } from "../../authoring/pfm/pfm-clipboard";
import {
  escapePfmText,
  serializePfmInline,
  serializePfmLink,
} from "../../authoring/pfm/pfm-serialization";

export type FormattingAction = MenuFormatting | "continue-list" | "indent-list" | "outdent-list";

export type ClipboardInput =
  | { kind: "clipboard"; plain?: string; rich?: RichPaste }
  | { kind: "plain"; text: string };

type SourceSelection = { anchor: number; head: number };

export type EditorChange = {
  changes: ChangeSet;
  selection?: SourceSelection;
  endings?: readonly LineEnding[];
};

type EditorCommandError = "protected-metadata";

type EditorPlan = Result.Result<Option.Option<EditorChange>, EditorCommandError>;

function planChange(
  state: EditorState,
  changes: ChangeSpec,
  selection?: SourceSelection,
  endings?: readonly LineEnding[],
): EditorPlan {
  const changeSet = state.changes(changes);

  if (changeSet.empty) {
    return Result.succeed(Option.none());
  }

  if (touchesHiddenText(state, changeSet)) {
    return Result.fail("protected-metadata");
  }

  return Result.succeed(Option.some({ changes: changeSet, selection, endings }));
}

export function isHistoryTransaction(transaction: Transaction) {
  return transaction.isUserEvent("undo") || transaction.isUserEvent("redo");
}

export function dispatchEditorChange(
  view: EditorView,
  change: EditorChange,
  userEvent:
    | "input.format"
    | "input.paste"
    | "input.drop"
    | "input.anchor"
    | "input.task"
    | "input.slash"
    | "input.embed-anchor",
) {
  view.dispatch({
    changes: change.changes,
    selection: change.selection,
    annotations: [
      ...(change.endings ? [suppliedEndings.of(change.endings)] : []),
      isolateHistory.of("full"),
    ],
    userEvent,
    scrollIntoView: userEvent !== "input.task" && userEvent !== "input.embed-anchor",
  });
}

function overlaps(range: SourceRange, span: SourceRange) {
  return range.fromUtf16 < span.toUtf16 && range.toUtf16 > span.fromUtf16;
}

function contains(outer: SourceRange, inner: SourceRange) {
  return outer.fromUtf16 <= inner.fromUtf16 && inner.toUtf16 <= outer.toUtf16;
}

function sameRange(left: SourceRange, right: SourceRange) {
  return left.fromUtf16 === right.fromUtf16 && left.toUtf16 === right.toUtf16;
}

function offsetRange(range: SourceRange, offset: number): SourceRange {
  return { fromUtf16: range.fromUtf16 + offset, toUtf16: range.toUtf16 + offset };
}

function canFormat(state: EditorState, range: SourceRange) {
  const { failed, literal, verbatim, directives } = readPfmProjection(state);
  const { fromUtf16, toUtf16 } = range;

  const touches = (span: SourceRange) =>
    fromUtf16 === toUtf16
      ? span.fromUtf16 <= fromUtf16 && fromUtf16 < span.toUtf16
      : overlaps(range, span);

  if (failed || literal.some(touches)) {
    return false;
  }

  if (verbatim.some(touches)) {
    return false;
  }

  return !directives.some(
    ({ opening, closing }) =>
      touches(opening) || (Option.isSome(closing) && touches(closing.value)),
  );
}

function direction(selection: SelectionRange, { fromUtf16, toUtf16 }: SourceRange) {
  return selection.anchor <= selection.head
    ? { anchor: fromUtf16, head: toUtf16 }
    : { anchor: toUtf16, head: fromUtf16 };
}

function selectedLines(state: EditorState) {
  const { from, to, empty } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(empty ? to : to - 1);

  return { first, last };
}

function canAddHeading(state: EditorState, line: Line) {
  const range = { fromUtf16: line.from, toUtf16: line.to };

  if (!canFormat(state, range)) {
    return false;
  }

  if (/^[ \t]*(?:>|#{1,6}(?:[ \t]|$)|(?:[-+*]|\d+[.)])[ \t])/.test(line.text)) {
    return false;
  }

  return !readPfmProjection(state).blocks.some(
    (span) => span.kind === "list-item" && overlaps(range, span.range),
  );
}

function planBlockChanges(state: EditorState, edits: ChangeSpec): EditorPlan {
  const changeSet = state.changes(edits);
  const { anchor, head } = state.selection.main;

  return planChange(state, changeSet, {
    anchor: changeSet.mapPos(anchor, 1),
    head: changeSet.mapPos(head, 1),
  });
}

function selectedHeadings(state: EditorState, first: Line, last: Line) {
  const headings = readPfmProjection(state).blocks.filter((block) => block.kind === "heading");

  const indexed = new Map(
    headings.map((block) => [state.doc.lineAt(block.range.fromUtf16).number, block]),
  );

  return Array.from({ length: last.number - first.number + 1 }, (_line, index) =>
    indexed.get(first.number + index),
  );
}

function planParagraph(state: EditorState): EditorPlan {
  const { first, last } = selectedLines(state);

  const changes = selectedHeadings(state, first, last).flatMap((heading) =>
    heading ? [{ from: heading.range.fromUtf16, to: heading.content.fromUtf16 }] : [],
  );

  return planBlockChanges(state, changes);
}

function planHeading(state: EditorState): EditorPlan {
  const { first, last } = selectedLines(state);
  const headings = selectedHeadings(state, first, last);

  const changes: ChangeSpec[] = [];

  for (let number = first.number; number <= last.number; number += 1) {
    const heading = headings[number - first.number];

    if (heading) {
      if (heading.level !== 2) {
        const from = heading.range.fromUtf16;
        changes.push({ from, to: from + heading.level, insert: "##" });
      }

      continue;
    }

    const line = state.doc.line(number);

    if (!canAddHeading(state, line)) {
      return Result.succeed(Option.none());
    }

    const indent = /^[ \t]*/.exec(line.text)?.[0].length ?? 0;
    const start = line.from + indent;

    if (
      readPfmProjection(state).protected.some(
        (span) => span.fromUtf16 <= start && start < span.toUtf16,
      )
    ) {
      return Result.fail("protected-metadata");
    }

    changes.push({ from: start, insert: "## " });
  }

  return planBlockChanges(state, changes);
}

const inlineActions = {
  bold: { kind: "strong", action: "strong" },
  italic: { kind: "emphasis", action: "emphasis" },
  "inline-code": { kind: "code", action: "inline-code" },
} as const;

function preservesInlineSpan(
  span: PfmProjection["inline"][number],
  range: SourceRange,
  kind: InlineKind,
) {
  const wholeSpan = contains(range, span.range);

  if (span.kind === "code") {
    return kind === "link" && wholeSpan;
  }

  if (kind === "link" && span.kind === "link") {
    return false;
  }

  return wholeSpan || contains(span.content, range);
}

function preservesInlineSpans(projection: PfmProjection, range: SourceRange, kind: InlineKind) {
  return projection.inline.every(
    (span) =>
      !overlaps(range, span.range) || (kind !== "code" && preservesInlineSpan(span, range, kind)),
  );
}

function planInline(state: EditorState, action: keyof typeof inlineActions): EditorPlan {
  const selected = state.selection.main;
  const { from, to, empty } = selected;
  const projection = readPfmProjection(state);
  const { kind, action: inlineAction } = inlineActions[action];
  const range = { fromUtf16: from, toUtf16: to };

  if (projection.protected.some((span) => overlaps(range, span))) {
    return Result.fail("protected-metadata");
  }

  if (!canFormat(state, range) || state.doc.lineAt(from).number !== state.doc.lineAt(to).number) {
    return Result.succeed(Option.none());
  }

  const existing = projection.inline.find(
    (span) => span.kind === kind && (sameRange(span.range, range) || contains(span.content, range)),
  );

  if (existing) {
    const content = existing.content;

    const changes = state.changes([
      { from: existing.range.fromUtf16, to: content.fromUtf16 },
      { from: content.toUtf16, to: existing.range.toUtf16 },
    ]);

    return planChange(state, changes, {
      anchor: changes.mapPos(selected.anchor),
      head: changes.mapPos(selected.head),
    });
  }

  const text = state.sliceDoc(from, to);

  if ((!empty && !text.trim()) || !preservesInlineSpans(projection, range, kind)) {
    return Result.succeed(Option.none());
  }

  const formatted = serializePfmInline(inlineAction, text, "pfm", {
    before: state.sliceDoc(Math.max(0, from - 2), from),
    after: state.sliceDoc(to, to + 2),
  });

  const changes = { from, to, insert: formatted.source };

  if (empty) {
    const opening = from - formatted.content.fromUtf16;
    const closing = opening + formatted.source.length;

    if (opening >= 0 && state.sliceDoc(opening, closing) === formatted.source) {
      return planChange(state, { from: opening, to: closing }, { anchor: opening, head: opening });
    }
  }

  const content = offsetRange(formatted.content, from);

  if (!empty && !rendersInlineContent(state, changes, kind, content)) {
    return Result.succeed(Option.none());
  }

  return planChange(state, changes, direction(selected, content));
}

type InsertChange = { from: number; to: number; insert: string };

function rendersInlineContent(
  state: EditorState,
  changes: InsertChange,
  kind: InlineKind,
  content: SourceRange,
) {
  return projectEditorChanges(state, state.changes(changes)).inline.some(
    (span) => span.kind === kind && sameRange(span.content, content),
  );
}

export function planFormatting(state: EditorState, action: FormattingAction): EditorPlan {
  switch (action) {
    case "heading":
      return planHeading(state);
    case "paragraph":
      return planParagraph(state);
    case "bold":
    case "italic":
    case "inline-code":
      return planInline(state, action);
    default: {
      const { first, last } = selectedLines(state);

      if (!canFormat(state, { fromUtf16: first.from, toUtf16: last.to })) {
        return Result.succeed(Option.none());
      }

      const planned = planListChanges(state, action, first, last);

      return planned
        ? planChange(state, planned.changes, planned.selection, planned.endings)
        : Result.succeed(Option.none());
    }
  }
}

type InlineKind = PfmProjection["inline"][number]["kind"];

function webUrl(text: string | undefined) {
  const url = text?.trim();

  if (!url || !/^https?:\/\/[^\s]+$/i.test(url)) {
    return undefined;
  }

  return URL.canParse(url) ? url : undefined;
}

// The caret can sit on either side of a concealed delimiter at a visible edge.
function includeLinkLabelDelimiters(projection: PfmProjection, selected: SourceRange) {
  let range = selected;

  for (const span of projection.inline) {
    if (span.kind === "link" || contains(span.content, range)) {
      continue;
    }

    if (contains(range, span.content)) {
      range = {
        fromUtf16: Math.min(range.fromUtf16, span.range.fromUtf16),
        toUtf16: Math.max(range.toUtf16, span.range.toUtf16),
      };
    }
  }

  return range;
}

function linkLabelSyntax(projection: PfmProjection, label: SourceRange) {
  const syntax: SourceRange[] = projection.escapes.map((escape) => ({
    ...escape,
    toUtf16: escape.toUtf16 + 1,
  }));

  for (const span of projection.inline) {
    if (span.kind === "link" || !contains(label, span.range)) {
      continue;
    }

    if (span.kind === "code") {
      syntax.push(span.range);
    } else {
      syntax.push(
        { fromUtf16: span.range.fromUtf16, toUtf16: span.content.fromUtf16 },
        { fromUtf16: span.content.toUtf16, toUtf16: span.range.toUtf16 },
      );
    }
  }

  return syntax.sort((a, b) => a.fromUtf16 - b.fromUtf16 || b.toUtf16 - a.toUtf16);
}

function escapedLinkLabel(state: EditorState, projection: PfmProjection, range: SourceRange) {
  let label = "";
  let cursor = range.fromUtf16;

  for (const span of linkLabelSyntax(projection, range)) {
    if (cursor <= span.fromUtf16 && span.toUtf16 <= range.toUtf16) {
      label += escapePfmText(state.sliceDoc(cursor, span.fromUtf16));
      label += state.sliceDoc(span.fromUtf16, span.toUtf16);
      cursor = span.toUtf16;
    }
  }

  return label + escapePfmText(state.sliceDoc(cursor, range.toUtf16));
}

function existingLinkLabel(projection: PfmProjection, range: SourceRange) {
  return projection.inline.find((span) => {
    if (span.kind !== "link" && span.kind !== "code") {
      return false;
    }

    return contains(span.range, range) && contains(range, span.content);
  });
}

function rendersPastedLink(state: EditorState, changes: InsertChange, label: SourceRange) {
  const projection = projectEditorChanges(state, state.changes(changes));
  const { from, insert } = changes;
  const range = { fromUtf16: from, toUtf16: from + insert.length };
  const content = offsetRange(label, from);

  return projection.inline.some(
    (span) =>
      span.kind === "link" && sameRange(span.range, range) && sameRange(span.content, content),
  );
}

function selectedLinkText(state: EditorState, range: SourceRange) {
  const selected = state.sliceDoc(range.fromUtf16, range.toUtf16);

  return selected.trim() && !selected.includes("\n") && canFormat(state, range);
}

function pastedLink(state: EditorState, url: string) {
  const { from, to } = state.selection.main;
  const selection = { fromUtf16: from, toUtf16: to };

  if (!selectedLinkText(state, selection)) {
    return undefined;
  }

  const projection = readPfmProjection(state);
  const range = includeLinkLabelDelimiters(projection, selection);
  const existing = existingLinkLabel(projection, range);

  if (!existing && !preservesInlineSpans(projection, range, "link")) {
    return undefined;
  }

  const replacement = existing?.range ?? range;
  const labelRange = existing?.kind === "link" ? existing.content : replacement;
  const link = serializePfmLink(escapedLinkLabel(state, projection, labelRange), url, "pfm");
  const changes = { from: replacement.fromUtf16, to: replacement.toUtf16, insert: link.source };

  return rendersPastedLink(state, changes, link.content) ? changes : undefined;
}

function blockGap(text: string, adjacent?: Line) {
  if (text.trim()) {
    return "\n\n";
  }

  return adjacent?.text.trim() ? "\n" : "";
}

function richInsertion(state: EditorState, rich: RichPaste) {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const left = state.sliceDoc(first.from, from);
  const right = state.sliceDoc(to, last.to);

  if (rich.kind === "inline") {
    return { insert: serializeRichInline(rich, left, right), trailing: 0 };
  }

  const previous = first.number > 1 ? state.doc.line(first.number - 1) : undefined;
  const next = last.number < state.doc.lines ? state.doc.line(last.number + 1) : undefined;
  const before = blockGap(left, previous);
  const after = blockGap(right, next);

  return { insert: before + rich.source + after, trailing: after.length };
}

function plainInsertion(text: string) {
  const endings: LineEnding[] = [];

  const insert = text.replace(/\r\n|\r|\n/g, (ending) => {
    endings.push(ending === "\r\n" ? "crlf" : ending === "\r" ? "cr" : "lf");

    return "\n";
  });

  return { insert, trailing: 0, endings };
}

function pasteInsertion(state: EditorState, input: ClipboardInput, url?: string) {
  if (input.kind === "plain") {
    return plainInsertion(input.text);
  }

  if (!url && input.rich) {
    const rich = richInsertion(state, input.rich);

    if (rich.insert) {
      return { ...rich, endings: [] };
    }
  }

  const plain = plainInsertion(input.plain ?? "");

  return { ...plain, insert: alignPastedLists(state, plain.insert) };
}

export function replaceSelectedText(state: EditorState, insert: string) {
  const { main, mainIndex, ranges } = state.selection;

  const changes = state.changes(
    ranges.map(({ from, to }, index) => ({
      from,
      to,
      insert: index === mainIndex ? insert : "",
    })),
  );

  return { changes, selection: { anchor: changes.mapPos(main.to, 1) } };
}

export function planPaste(state: EditorState, input: ClipboardInput): EditorPlan {
  const { ranges } = state.selection;
  const url = input.kind === "clipboard" ? webUrl(input.plain) : undefined;
  const link = url && ranges.length === 1 && pastedLink(state, url);

  if (link) {
    const caret = link.from + link.insert.length;

    return planChange(state, link, { anchor: caret, head: caret });
  }

  const { insert, trailing, endings } = pasteInsertion(state, input, url);

  if (!insert) {
    return Result.succeed(Option.none());
  }

  const { changes, selection } = replaceSelectedText(state, insert);
  const caret = selection.anchor - trailing;

  return planChange(
    state,
    changes,
    { anchor: caret, head: caret },
    endings.length ? endings : undefined,
  );
}
