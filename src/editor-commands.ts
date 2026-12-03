import { isolateHistory } from "@codemirror/commands";
import { type ChangeSpec, type EditorState, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { EditStep, LineEnding } from "./campaign-workspace";
import { suppliedEndings, planEditStep } from "./editor-line-endings";
import { readPfmProjection, touchesHiddenText } from "./editor-projection";
import { planListChanges } from "./editor-lists";
import type { SourceRange } from "./pfm";
import { serializePfmInline, serializePfmLink } from "./pfm-serialization";

export type FormattingAction =
  | "heading"
  | "paragraph"
  | "bold"
  | "italic"
  | "inline-code"
  | "continue-list"
  | "indent-list"
  | "outdent-list";

export type EditorMenuAction =
  | {
      kind: "format";
      action: Exclude<FormattingAction, "continue-list" | "indent-list" | "outdent-list">;
    }
  | { kind: "paste-plain"; text: string };

export type ClipboardInput = { plain: Option.Option<string>; html: Option.Option<string> };

type SourceSelection = { anchor: number; head: number };

type EditorChange = { step: EditStep; selection: SourceSelection };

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

  const tr = state.update({
    changes: changeSet,
    selection,
    filter: false,
    annotations: endings && suppliedEndings.of(endings),
  });

  return Result.succeed(Option.some({ step: planEditStep(tr), selection: tr.newSelection.main }));
}

export function dispatchEditorChange(
  view: EditorView,
  change: EditorChange,
  userEvent: "input.format" | "input.paste",
) {
  view.dispatch({
    changes: change.step.changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
      from: fromUtf16,
      to: toUtf16,
      insert: insertLf,
    })),
    selection: change.selection,
    annotations: [
      suppliedEndings.of(change.step.changes.flatMap(({ lineEndings }) => lineEndings)),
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
      changes.push({ from: line.from + indent, insert: "## " });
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
      span.kind !== "code" &&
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

  const formatted = serializePfmInline(inlineAction, text, "pfm");
  const changes = { from, to, insert: formatted.source };

  if (empty) {
    const opening = from - formatted.content.fromUtf16;
    const closing = opening + formatted.source.length;

    if (opening >= 0 && state.sliceDoc(opening, closing) === formatted.source) {
      return planChange(state, { from: opening, to: closing }, { anchor: opening, head: opening });
    }
  }

  if (!empty) {
    const formattedState = state.update({ changes, filter: false }).state;
    const content = formatted.content;

    if (
      !readPfmProjection(formattedState).inline.some(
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
        ? planChange(state, planned.changes, planned.selection)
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
  const { from, to, empty } = state.selection.main;
  const selected = state.sliceDoc(from, to);

  if (empty || !selected.trim() || selected.includes("\n") || !canFormat(state, from, to)) {
    return undefined;
  }

  const spans = readPfmProjection(state).inline;

  const existing = spans.find(
    ({ kind, range, content }) =>
      (kind === "link" || kind === "code") &&
      range.fromUtf16 <= from &&
      from <= content.fromUtf16 &&
      content.toUtf16 <= to &&
      to <= range.toUtf16,
  );

  if (existing) {
    const label = existing.kind === "link" ? existing.content : existing.range;

    return {
      from: existing.range.fromUtf16,
      to: existing.range.toUtf16,
      insert: serializePfmLink(state.sliceDoc(label.fromUtf16, label.toUtf16), url, "pfm").source,
    };
  }

  if (!preservesInlineSpans(state, from, to, "link")) {
    return undefined;
  }

  const completeMark = spans.some(({ range }) => from <= range.fromUtf16 && range.toUtf16 <= to);

  return {
    from,
    to,
    insert: serializePfmLink(selected, url, completeMark ? "pfm" : "text").source,
  };
}

export function planPaste(
  state: EditorState,
  input: ClipboardInput,
  convertHtml: (html: string) => string | undefined,
  asPlain = false,
): EditorPlan {
  const plain = Option.isSome(input.plain) ? input.plain.value : undefined;
  const html = Option.isSome(input.html) ? input.html.value : undefined;
  const { from, to } = state.selection.main;
  const url = asPlain ? undefined : webUrl(plain);
  const link = url && pastedLink(state, url);
  const endings: LineEnding[] = [];
  let insert: string | undefined;

  if (link) {
    const caret = link.from + link.insert.length;

    return planChange(state, link, { anchor: caret, head: caret });
  }

  if (!asPlain && !url && html) {
    insert = convertHtml(html);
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

  const caret = from + insert.length;

  return planChange(
    state,
    { from, to, insert },
    { anchor: caret, head: caret },
    endings.length ? endings : undefined,
  );
}
