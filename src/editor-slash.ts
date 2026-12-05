import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { EditorChange } from "./editor-commands";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-pfm-state";
import { serializeEmbedReference, type EmbedReference } from "./embed-reference";
import { localBlockSource, type LocalBlock } from "./slash-choices";
import type { SourceRange } from "./pfm";

export type SlashQuery = SourceRange & { text: string };

export type InsertChoice =
  | { kind: "local"; block: LocalBlock }
  | { kind: "embed"; reference: EmbedReference };

type SlashError = "stale-query" | "invalid-context" | "protected-range";

export function slashQueryAtCaret(state: EditorState): SlashQuery | undefined {
  const { main } = state.selection;

  if (!main.empty) {
    return undefined;
  }

  const line = state.doc.lineAt(main.head);
  const match = /(?:^|\s)(\/[\p{L}\p{N} -]*)$/u.exec(state.sliceDoc(line.from, main.head));

  if (match) {
    return { fromUtf16: main.head - match[1].length, toUtf16: main.head, text: match[1].slice(1) };
  }
}

export function acceptsSlashQuery(state: EditorState, query: SlashQuery) {
  const projection = readPfmProjection(state);
  const line = state.doc.lineAt(query.fromUtf16);

  const inParagraph = projection.passages.targets.some(
    ({ kind, range }) =>
      kind === "paragraph" && range.fromUtf16 <= query.fromUtf16 && query.toUtf16 <= range.toUtf16,
  );

  return (
    !projection.failed &&
    inParagraph &&
    !state.sliceDoc(query.toUtf16, line.to).trim() &&
    ![...projection.literal, ...projection.verbatim].some(
      ({ fromUtf16, toUtf16 }) => fromUtf16 <= query.fromUtf16 && query.fromUtf16 < toUtf16,
    )
  );
}

export function planSlashInsertion(
  state: EditorState,
  query: SlashQuery,
  choice: InsertChoice,
): Result.Result<EditorChange, SlashError> {
  const current = slashQueryAtCaret(state);

  if (
    !current ||
    current.fromUtf16 !== query.fromUtf16 ||
    current.toUtf16 !== query.toUtf16 ||
    current.text !== query.text
  ) {
    return Result.fail("stale-query");
  }

  const line = state.doc.lineAt(query.fromUtf16);
  const blank = !state.sliceDoc(line.from, query.fromUtf16).trim();
  const from = blank ? line.from : query.fromUtf16;
  const previous = line.number > 1 && state.doc.line(line.number - 1).text.trim();
  const prefix = blank ? (previous ? "\n" : "") : "\n\n";
  const next = line.number < state.doc.lines && state.doc.line(line.number + 1).text.trim();
  const suffix = line.to === state.doc.length ? "\n\n" : next ? "\n" : "";

  const snippet =
    choice.kind === "local"
      ? localBlockSource(choice.block)
      : { source: serializeEmbedReference(choice.reference) };

  const start = from + prefix.length;
  const changes = state.changes({ from, to: line.to, insert: prefix + snippet.source + suffix });

  if (touchesHiddenText(state, changes)) {
    return Result.fail("protected-range");
  }

  const projected = projectEditorChanges(state, changes);

  if (
    !acceptsSlashQuery(state, query) ||
    !projected.passages.targets.some(({ range }) => range.fromUtf16 === start)
  ) {
    return Result.fail("invalid-context");
  }

  const caret = start + ("from" in snippet ? snippet.from : snippet.source.length + 1);
  const head = "to" in snippet ? start + snippet.to : caret;

  return Result.succeed({ changes, selection: { anchor: caret, head } });
}
