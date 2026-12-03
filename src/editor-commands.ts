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

  return (
    !failed &&
    ![...literal, ...verbatim].some((span) => overlaps(from, to, span)) &&
    !directives.some(
      ({ opening, closing }) =>
        overlaps(from, to, opening) ||
        (Option.isSome(closing) && overlaps(from, to, closing.value)),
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

    if (touchesHiddenText(state, state.changes({ from: line.from, to: line.to, insert: "#" }))) {
      return Result.fail("protected-metadata");
    }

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

  return planChange(state, changes);
}

const inlineActions = {
  bold: { kind: "strong", action: "strong", marker: "*" },
  italic: { kind: "emphasis", action: "emphasis", marker: "_" },
  "inline-code": { kind: "code", action: "inline-code", marker: "`" },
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
  const { kind, action: inlineAction, marker } = inlineActions[action];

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

  if (empty && state.sliceDoc(Math.max(0, from - 1), to + 1) === marker + marker) {
    return planChange(state, { from: from - 1, to: to + 1 }, { anchor: from - 1, head: from - 1 });
  }

  const formatted = empty
    ? { source: marker + marker, content: { fromUtf16: 1, toUtf16: 1 } }
    : serializePfmInline(inlineAction, text, "pfm");

  const changes = { from, to, insert: formatted.source };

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

export function planPaste(
  state: EditorState,
  input: ClipboardInput,
  convertHtml: (html: string) => string | undefined,
  asPlain = false,
): EditorPlan {
  const plain = Option.isSome(input.plain) ? input.plain.value : undefined;
  const html = Option.isSome(input.html) ? input.html.value : undefined;
  const { from, to, empty } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const url = asPlain ? undefined : webUrl(plain);
  const endings: LineEnding[] = [];
  let insert: string | undefined;

  if (
    url &&
    !empty &&
    text.trim() &&
    !text.includes("\n") &&
    canFormat(state, from, to) &&
    preservesInlineSpans(state, from, to, "link")
  ) {
    const completeMark = readPfmProjection(state).inline.some(
      ({ range }) => from <= range.fromUtf16 && range.toUtf16 <= to,
    );

    insert = serializePfmLink(text, url, completeMark ? "pfm" : "text").source;
  } else if (!asPlain && !url && html) {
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
