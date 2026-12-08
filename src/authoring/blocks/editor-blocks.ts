import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { EmbedSource } from "../embeds/embed-content";
import type { EditorChange } from "../../writing/editor/editor-commands";
import {
  projectEditorChanges,
  readPfmProjection,
  touchesHiddenText,
} from "../../writing/editor/editor-pfm-state";
import {
  resolveBlockAnchor,
  serializeBlockAnchor,
  type BlockAnchor,
  type BlockIndex,
  type BlockTarget,
} from "./pfm-blocks";

export { separateOrphanedAnchors } from "./orphaned-anchors";

export type AnchorError = "no-target" | "ambiguous-anchor" | "protected-range" | "stale-source";

export type BlockAnchorPlan = { anchor: BlockAnchor; change: Option.Option<EditorChange> };

export function passageAtSelection(state: EditorState) {
  const { from, to } = state.selection.main;
  const { targets } = readPfmProjection(state).passages;

  const onTargetLine = ({ kind, focusFromUtf16 }: BlockTarget) =>
    kind !== "section" || state.doc.lineAt(from).number === state.doc.lineAt(focusFromUtf16).number;

  const target = targets.find(
    (target) =>
      target.range.fromUtf16 <= from && from < target.range.toUtf16 && onTargetLine(target),
  );

  if (target) {
    return to <= target.range.toUtf16 ? target : undefined;
  }

  if (from === to) {
    return targets.findLast((target) => target.range.toUtf16 === from && onTargetLine(target));
  }
}

export function planBlockAnchor(
  state: EditorState,
  target: BlockTarget,
  newAnchor: BlockAnchor,
): Result.Result<BlockAnchorPlan, AnchorError> {
  const projection = readPfmProjection(state);
  const { fromUtf16: from } = target.range;

  if (!projection.passages.targets.includes(target)) {
    return Result.fail("stale-source");
  }

  if (projection.protected.some((span) => span.fromUtf16 <= from && from < span.toUtf16)) {
    return Result.fail("protected-range");
  }

  if (Option.isSome(target.anchor)) {
    const anchor = target.anchor.value;

    return Result.pipe(
      resolveBlockAnchor(projection.passages, anchor),
      Result.map(() => ({ anchor, change: Option.none() })),
    );
  }

  return insertBlockAnchor(state, from, newAnchor);
}

function insertBlockAnchor(
  state: EditorState,
  from: number,
  newAnchor: BlockAnchor,
): Result.Result<BlockAnchorPlan, AnchorError> {
  const insert = serializeBlockAnchor(newAnchor) + "\n";
  const changes = state.changes({ from, insert });

  if (touchesHiddenText(state, changes)) {
    return Result.fail("protected-range");
  }

  const next = projectEditorChanges(state, changes);

  return Result.pipe(
    anchorAtOffset(next.passages, newAnchor, from + insert.length),
    Result.map((anchor) => {
      const current = state.selection.main;

      const selection = {
        anchor: changes.mapPos(current.anchor, 1),
        head: changes.mapPos(current.head, 1),
      };

      return { anchor, change: Option.some({ changes, selection }) };
    }),
  );
}

function anchorAtOffset(
  passages: BlockIndex,
  anchor: BlockAnchor,
  from: number,
): Result.Result<BlockAnchor, "ambiguous-anchor" | "no-target"> {
  return Result.pipe(
    resolveBlockAnchor(passages, anchor),
    Result.andThen((target) =>
      Option.isSome(target) && target.value.range.fromUtf16 === from
        ? Result.succeed(anchor)
        : Result.fail("no-target" as const),
    ),
  );
}

export function planTaskToggle(state: EditorState, from: number): EditorChange | undefined {
  for (const item of readPfmProjection(state).blocks) {
    if (item.kind !== "list-item" || item.task?.range.fromUtf16 !== from) {
      continue;
    }

    const changes = state.changes({
      from: from + 1,
      to: from + 2,
      insert: item.task.checked ? " " : "x",
    });

    const { anchor, head } = state.selection.main;

    return touchesHiddenText(state, changes) ? undefined : { changes, selection: { anchor, head } };
  }
}

export function currentSourcePassage(
  state: EditorState,
  source: EmbedSource,
  target: BlockTarget,
): Result.Result<BlockTarget, "stale-source"> {
  if (
    state.sliceDoc() !== source.markdown ||
    !source.document.projection.passages.targets.includes(target)
  ) {
    return Result.fail("stale-source");
  }

  const current = readPfmProjection(state).passages.targets.find(
    ({ kind, range }) =>
      kind === target.kind &&
      range.fromUtf16 === target.range.fromUtf16 &&
      range.toUtf16 === target.range.toUtf16,
  );

  return current ? Result.succeed(current) : Result.fail("stale-source");
}
