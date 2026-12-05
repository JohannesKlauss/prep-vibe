import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { EditorChange } from "./editor-commands";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-pfm-state";
import { serializeEmbedReference, type EmbedReference } from "./embed-reference";
import { builtInBlockSource } from "./pfm-block-catalog";
import type { LocalBlock } from "./slash-choices";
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

function replacesCurrentQuery(state: EditorState, query: SlashQuery) {
  const { main } = state.selection;

  return (
    main.empty &&
    main.head === query.toUtf16 &&
    state.sliceDoc(query.fromUtf16, query.toUtf16) === "/" + query.text
  );
}

function insertionLine(state: EditorState, query: SlashQuery) {
  const { doc } = state;
  const line = doc.lineAt(query.fromUtf16);
  const blank = !state.sliceDoc(line.from, query.fromUtf16).trim();
  const previous = line.number > 1 && doc.line(line.number - 1).text.trim();
  const next = line.number < doc.lines && doc.line(line.number + 1).text.trim();

  return {
    from: blank ? line.from : query.fromUtf16,
    to: line.to,
    prefix: blank ? (previous ? "\n" : "") : "\n\n",
    suffix: line.to === doc.length ? "\n\n" : next ? "\n" : "",
  };
}

function slashSnippet(choice: InsertChoice) {
  if (choice.kind === "local") {
    return builtInBlockSource(choice.block);
  }

  const source = serializeEmbedReference(choice.reference);

  return { source, from: source.length + 1, to: source.length + 1 };
}

export function planSlashInsertion(
  state: EditorState,
  query: SlashQuery,
  choice: InsertChoice,
): Result.Result<EditorChange, SlashError> {
  if (!replacesCurrentQuery(state, query)) {
    return Result.fail("stale-query");
  }

  const { from, to, prefix, suffix } = insertionLine(state, query);
  const snippet = slashSnippet(choice);
  const start = from + prefix.length;
  const changes = state.changes({ from, to, insert: prefix + snippet.source + suffix });

  if (touchesHiddenText(state, changes)) {
    return Result.fail("protected-range");
  }

  const projected = projectEditorChanges(state, changes);
  const found = projected.passages.targets.some(({ range }) => range.fromUtf16 === start);

  if (!found || !acceptsSlashQuery(state, query)) {
    return Result.fail("invalid-context");
  }

  return Result.succeed({
    changes,
    selection: { anchor: start + snippet.from, head: start + snippet.to },
  });
}
