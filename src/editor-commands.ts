import { isolateHistory } from "@codemirror/commands";
import {
  type ChangeSet,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { LineEnding } from "./campaign-workspace";
import { suppliedEndings } from "./editor-line-endings";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-projection";
import { planListChanges } from "./editor-lists";
import type { MenuFormatting } from "./editor-menu";
import type { SourceRange } from "./pfm";
import { serializeRichInline, type RichPaste } from "./pfm-clipboard";
import { escapePfmText, serializePfmInline, serializePfmLink } from "./pfm-serialization";

export type FormattingAction = MenuFormatting | "continue-list" | "indent-list" | "outdent-list";

export type ClipboardInput =
  | { kind: "clipboard"; plain?: string; rich?: RichPaste }
  | { kind: "plain"; text: string };

type SourceSelection = { anchor: number; head: number };

type EditorChange = {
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

export function dispatchEditorChange(
  view: EditorView,
  change: EditorChange,
  userEvent: "input.format" | "input.paste",
) {
  view.dispatch({
    changes: change.changes,
    selection: change.selection,
    annotations: [
      ...(change.endings ? [suppliedEndings.of(change.endings)] : []),
      isolateHistory.of("full"),
    ],
    userEvent,
    scrollIntoView: true,
  });
}

function overlaps(from: number, to: number, span: SourceRange) {
  return from < span.toUtf16 && to > span.fromUtf16;
}

function contains(from: number, to: number, span: SourceRange) {
  return span.fromUtf16 <= from && to <= span.toUtf16;
}

function canFormat(state: EditorState, from: number, to: number) {
  const { failed, literal, verbatim, directives } = readPfmProjection(state);

  const touches = (span: SourceRange) =>
    from === to ? span.fromUtf16 <= from && from < span.toUtf16 : overlaps(from, to, span);

  return (
    !failed &&
    !literal.some(touches) &&
    !verbatim.some(touches) &&
    !directives.some(
      ({ opening, closing }) =>
        touches(opening) || (Option.isSome(closing) && touches(closing.value)),
    )
  );
}

function direction(selection: SelectionRange, from: number, to: number) {
  return selection.anchor <= selection.head
    ? { anchor: from, head: to }
    : { anchor: to, head: from };
}

function selectedLines(state: EditorState) {
  const { from, to, empty } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(empty ? to : to - 1);

  return { first, last };
}

function planBlock(state: EditorState, action: "heading" | "paragraph"): EditorPlan {
  const { first, last } = selectedLines(state);
  const projection = readPfmProjection(state);

  const headings = new Map(
    projection.blocks.flatMap((block) =>
      block.kind === "heading"
        ? [[state.doc.lineAt(block.range.fromUtf16).number, block] as const]
        : [],
    ),
  );

  const changes = [];

  for (let number = first.number; number <= last.number; number += 1) {
    const line = state.doc.line(number);

    const heading = headings.get(number);

    if (action === "paragraph" && heading) {
      changes.push({ from: heading.range.fromUtf16, to: heading.content.fromUtf16 });
    } else if (action === "heading" && heading && heading.level !== 2) {
      const start = heading.range.fromUtf16;
      changes.push({ from: start, to: start + heading.level, insert: "##" });
    } else if (action === "heading" && !heading) {
      if (
        !canFormat(state, line.from, line.to) ||
        projection.blocks.some(
          (span) => span.kind === "list-item" && overlaps(line.from, line.to, span.range),
        ) ||
        /^[ \t]*(?:>|#{1,6}(?:[ \t]|$)|(?:[-+*]|\d+[.)])[ \t])/.test(line.text)
      ) {
        return Result.succeed(Option.none());
      }

      const indent = /^[ \t]*/.exec(line.text)?.[0].length ?? 0;
      const start = line.from + indent;

      if (projection.protected.some((span) => span.fromUtf16 <= start && start < span.toUtf16)) {
        return Result.fail("protected-metadata");
      }

      changes.push({ from: start, insert: "## " });
    }
  }

  const changeSet = state.changes(changes);
  const { anchor, head } = state.selection.main;

  return planChange(state, changeSet, {
    anchor: changeSet.mapPos(anchor, 1),
    head: changeSet.mapPos(head, 1),
  });
}

const inlineActions = {
  bold: { kind: "strong", action: "strong" },
  italic: { kind: "emphasis", action: "emphasis" },
  "inline-code": { kind: "code", action: "inline-code" },
} as const;

function preservesInlineSpans(
  state: EditorState,
  from: number,
  to: number,
  kind: "strong" | "emphasis" | "code" | "link",
) {
  return readPfmProjection(state).inline.every((span) => {
    if (!overlaps(from, to, span.range)) {
      return true;
    }

    return (
      (span.kind !== "code" ||
        (kind === "link" && from <= span.range.fromUtf16 && span.range.toUtf16 <= to)) &&
      kind !== "code" &&
      (kind !== "link" || span.kind !== "link") &&
      (contains(from, to, span.content) ||
        contains(span.range.fromUtf16, span.range.toUtf16, {
          fromUtf16: from,
          toUtf16: to,
        }))
    );
  });
}

function planInline(state: EditorState, action: keyof typeof inlineActions): EditorPlan {
  const selected = state.selection.main;
  const { from, to, empty } = selected;
  const projection = readPfmProjection(state);
  const { kind, action: inlineAction } = inlineActions[action];

  if (projection.protected.some((span) => overlaps(from, to, span))) {
    return Result.fail("protected-metadata");
  }

  if (
    !canFormat(state, from, to) ||
    state.doc.lineAt(from).number !== state.doc.lineAt(to).number
  ) {
    return Result.succeed(Option.none());
  }

  const existing = projection.inline.find(
    (span) =>
      span.kind === kind &&
      ((span.range.fromUtf16 === from && span.range.toUtf16 === to) ||
        contains(from, to, span.content)),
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

  if ((!empty && !text.trim()) || !preservesInlineSpans(state, from, to, kind)) {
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

  if (!empty) {
    const projection = projectEditorChanges(state, state.changes(changes));
    const content = formatted.content;

    if (
      !projection.inline.some(
        (span) =>
          span.kind === kind &&
          span.content.fromUtf16 === from + content.fromUtf16 &&
          span.content.toUtf16 === from + content.toUtf16,
      )
    ) {
      return Result.succeed(Option.none());
    }
  }

  return planChange(
    state,
    changes,
    direction(selected, from + formatted.content.fromUtf16, from + formatted.content.toUtf16),
  );
}

export function planFormatting(state: EditorState, action: FormattingAction): EditorPlan {
  switch (action) {
    case "heading":
    case "paragraph":
      return planBlock(state, action);
    case "bold":
    case "italic":
    case "inline-code":
      return planInline(state, action);
    default: {
      const { first, last } = selectedLines(state);

      if (!canFormat(state, first.from, last.to)) {
        return Result.succeed(Option.none());
      }

      const planned = planListChanges(state, action, first, last);

      return planned
        ? planChange(state, planned.changes, planned.selection, planned.endings)
        : Result.succeed(Option.none());
    }
  }
}

function webUrl(text: string | undefined) {
  const url = text?.trim();

  if (!url || !/^https?:\/\/[^\s]+$/i.test(url) || !URL.canParse(url)) {
    return undefined;
  }

  return url;
}

function pastedLink(state: EditorState, url: string) {
  const { empty } = state.selection.main;
  let { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);

  if (empty || !selected.trim() || selected.includes("\n") || !canFormat(state, from, to)) {
    return undefined;
  }

  const { inline, escapes } = readPfmProjection(state);

  // The caret can sit on either side of a concealed delimiter at a visible edge.
  for (const { kind, range, content } of inline) {
    if (kind === "link" || contains(from, to, content)) {
      continue;
    }

    if (range.fromUtf16 < from && from <= content.fromUtf16 && content.toUtf16 <= to) {
      from = range.fromUtf16;
    }

    if (from <= content.fromUtf16 && content.toUtf16 <= to && to < range.toUtf16) {
      to = range.toUtf16;
    }
  }

  const existing = inline.find(
    ({ kind, range, content }) =>
      (kind === "link" || kind === "code") &&
      range.fromUtf16 <= from &&
      from <= content.fromUtf16 &&
      content.toUtf16 <= to &&
      to <= range.toUtf16,
  );

  if (!existing && !preservesInlineSpans(state, from, to, "link")) {
    return undefined;
  }

  const labelRange = existing?.kind === "link" ? existing.content : existing?.range;
  const labelFrom = labelRange?.fromUtf16 ?? from;
  const labelTo = labelRange?.toUtf16 ?? to;

  const syntax: SourceRange[] = escapes.map((escape) => ({
    ...escape,
    toUtf16: escape.toUtf16 + 1,
  }));

  for (const span of inline) {
    if (span.kind === "link" || span.range.fromUtf16 < labelFrom || labelTo < span.range.toUtf16) {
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

  syntax.sort((a, b) => a.fromUtf16 - b.fromUtf16 || b.toUtf16 - a.toUtf16);
  let label = "";
  let cursor = labelFrom;

  for (const span of syntax) {
    if (cursor <= span.fromUtf16 && span.toUtf16 <= labelTo) {
      label += escapePfmText(state.sliceDoc(cursor, span.fromUtf16));
      label += state.sliceDoc(span.fromUtf16, span.toUtf16);
      cursor = span.toUtf16;
    }
  }

  label += escapePfmText(state.sliceDoc(cursor, labelTo));
  const link = serializePfmLink(label, url, "pfm");
  const start = existing?.range.fromUtf16 ?? from;
  const end = existing?.range.toUtf16 ?? to;
  const changes = { from: start, to: end, insert: link.source };

  return projectEditorChanges(state, state.changes(changes)).inline.some(
    (span) =>
      span.kind === "link" &&
      span.range.fromUtf16 === start &&
      span.range.toUtf16 === start + link.source.length &&
      span.content.fromUtf16 === start + link.content.fromUtf16 &&
      span.content.toUtf16 === start + link.content.toUtf16,
  )
    ? changes
    : undefined;
}

function richInsertion(state: EditorState, rich: RichPaste, from: number, to: number) {
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const left = state.sliceDoc(first.from, from);
  const right = state.sliceDoc(to, last.to);

  if (rich.kind === "inline") {
    return { insert: serializeRichInline(rich, left, right), trailing: 0 };
  }

  const before = left.trim()
    ? "\n\n"
    : first.number > 1 && state.doc.line(first.number - 1).text.trim()
      ? "\n"
      : "";

  const after = right.trim()
    ? "\n\n"
    : last.number < state.doc.lines && state.doc.line(last.number + 1).text.trim()
      ? "\n"
      : "";

  return { insert: before + rich.source + after, trailing: after.length };
}

export function planPaste(state: EditorState, input: ClipboardInput): EditorPlan {
  const plain = input.kind === "plain" ? input.text : input.plain;
  const { from, to } = state.selection.main;
  const url = input.kind === "clipboard" ? webUrl(plain) : undefined;
  const link = url && pastedLink(state, url);
  const endings: LineEnding[] = [];
  let insert: string | undefined;
  let trailing = 0;

  if (link) {
    const caret = link.from + link.insert.length;

    return planChange(state, link, { anchor: caret, head: caret });
  }

  if (input.kind === "clipboard" && !url && input.rich) {
    ({ insert, trailing } = richInsertion(state, input.rich, from, to));
  }

  if (!insert && plain) {
    insert = plain.replace(/\r\n|\r|\n/g, (ending) => {
      endings.push(ending === "\r\n" ? "crlf" : ending === "\r" ? "cr" : "lf");

      return "\n";
    });
  }

  if (!insert) {
    return Result.succeed(Option.none());
  }

  const caret = from + insert.length - trailing;

  return planChange(
    state,
    { from, to, insert },
    { anchor: caret, head: caret },
    endings.length ? endings : undefined,
  );
}
