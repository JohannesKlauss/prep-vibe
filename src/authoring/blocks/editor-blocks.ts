import type { EditorState, Transaction } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import type { EmbedSource } from "../embeds/embed-content";
import type { EditorChange } from "../../writing/editor/editor-commands";
import {
  projectEditorChanges,
  readPfmProjection,
  touchesHiddenText,
} from "../../writing/editor/editor-pfm-state";
import {
  blockAnchor,
  resolveBlockAnchor,
  serializeBlockAnchor,
  type BlockAnchor,
  type BlockTarget,
} from "./pfm-blocks";

export type AnchorError = "no-target" | "ambiguous-anchor" | "protected-range" | "stale-source";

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
  newAnchor: BlockAnchor = v.parse(blockAnchor, crypto.randomUUID()),
): Result.Result<{ anchor: BlockAnchor; change: Option.Option<EditorChange> }, AnchorError> {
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
    const resolved = resolveBlockAnchor(projection.passages, anchor);

    return Result.isFailure(resolved)
      ? resolved
      : Result.succeed({ anchor, change: Option.none() });
  }

  const insert = serializeBlockAnchor(newAnchor) + "\n";
  const changes = state.changes({ from, insert });

  if (touchesHiddenText(state, changes)) {
    return Result.fail("protected-range");
  }

  const next = projectEditorChanges(state, changes);
  const resolved = resolveBlockAnchor(next.passages, newAnchor);

  if (Result.isFailure(resolved)) {
    return resolved;
  }

  if (
    Option.isNone(resolved.value) ||
    resolved.value.value.range.fromUtf16 !== from + insert.length
  ) {
    return Result.fail("no-target");
  }

  const { anchor, head } = state.selection.main;
  const selection = { anchor: changes.mapPos(anchor, 1), head: changes.mapPos(head, 1) };

  return Result.succeed({ anchor: newAnchor, change: Option.some({ changes, selection }) });
}

function removesPassage(state: EditorState, target: BlockTarget, from: number, to: number) {
  const { fromUtf16: start, toUtf16: end } = target.range;

  return (
    start <= from &&
    from < end &&
    !state.sliceDoc(start, from).trim() &&
    (end <= to || !state.sliceDoc(to, end).trim())
  );
}

export function separateOrphanedAnchors(tr: Transaction) {
  const { startState } = tr;

  const anchored = readPfmProjection(startState).passages.targets.filter(({ anchor }) =>
    Option.isSome(anchor),
  );

  const separators: { from: number; insert: string }[] = [];

  if (!anchored.length) {
    return separators;
  }

  tr.changes.iterChanges((from, to, after, _toAfter, insert) => {
    if (
      insert.toString().trim() ||
      !anchored.some((target) => removesPassage(startState, target, from, to))
    ) {
      return;
    }

    const remaining = tr.newDoc.lineAt(after);

    if (remaining.text.trim() || remaining.to === tr.newDoc.length) {
      separators.push({ from: after, insert: "\n" });
    }
  });

  return separators;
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

export function planSourceAnchor(state: EditorState, source: EmbedSource, target: BlockTarget) {
  if (
    state.sliceDoc() !== source.markdown ||
    !source.document.projection.passages.targets.includes(target)
  ) {
    return Result.fail("stale-source" as const);
  }

  const current = readPfmProjection(state).passages.targets.find(
    ({ kind, range }) =>
      kind === target.kind &&
      range.fromUtf16 === target.range.fromUtf16 &&
      range.toUtf16 === target.range.toUtf16,
  );

  return current ? planBlockAnchor(state, current) : Result.fail("stale-source" as const);
}
