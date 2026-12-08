import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { EditorChange } from "../../writing/editor/editor-commands";
import {
  projectEditorChanges,
  readPfmProjection,
  touchesHiddenText,
} from "../../writing/editor/editor-pfm-state";
import { placeBlock, blockForChoice, type InsertChoice } from "./block-insertion";
import type { SourceRange } from "../pfm/pfm";

export type SlashQuery = SourceRange & { text: string };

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

export function planSlashInsertion(
  state: EditorState,
  query: SlashQuery,
  choice: InsertChoice,
): Result.Result<EditorChange, SlashError> {
  if (!replacesCurrentQuery(state, query)) {
    return Result.fail("stale-query");
  }

  const doc = state.doc;
  const line = doc.lineAt(query.fromUtf16);

  const placed = placeBlock(blockForChoice(choice), {
    from: line.from,
    to: line.to,
    queryStart: query.fromUtf16,
    beforeQuery: state.sliceDoc(line.from, query.fromUtf16),
    previousLine: line.number > 1 ? doc.line(line.number - 1).text : undefined,
    nextLine: line.number < doc.lines ? doc.line(line.number + 1).text : undefined,
  });

  const changes = state.changes(placed.edit);

  if (touchesHiddenText(state, changes)) {
    return Result.fail("protected-range");
  }

  const projected = projectEditorChanges(state, changes);
  const found = projected.passages.targets.some(({ range }) => range.fromUtf16 === placed.start);

  if (!found || !acceptsSlashQuery(state, query)) {
    return Result.fail("invalid-context");
  }

  return Result.succeed({
    changes,
    selection: placed.selection,
  });
}
