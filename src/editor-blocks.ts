import type { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { EditorChange } from "./editor-commands";
import { projectEditorChanges, readPfmProjection, touchesHiddenText } from "./editor-projection";
import {
  resolveBlockAnchor,
  serializeBlockAnchor,
  type BlockAnchor,
  type BlockTarget,
} from "./pfm-blocks";

export type AnchorError = "no-target" | "ambiguous-anchor" | "protected-range" | "stale-source";

export function passageAtSelection(state: EditorState) {
  const { from, to } = state.selection.main;
  const { targets } = readPfmProjection(state);

  const target = targets.find(
    ({ range, focusFromUtf16, kind }) =>
      range.fromUtf16 <= from &&
      from <= range.toUtf16 &&
      (kind !== "section" ||
        state.doc.lineAt(from).number === state.doc.lineAt(focusFromUtf16).number),
  );

  return target && to <= target.range.toUtf16 ? target : undefined;
}

export function planBlockAnchor(
  state: EditorState,
  target: BlockTarget,
  newAnchor: BlockAnchor,
): Result.Result<{ anchor: BlockAnchor; change: Option.Option<EditorChange> }, AnchorError> {
  const projection = readPfmProjection(state);
  const { fromUtf16: from } = target.range;

  if (!projection.targets.includes(target)) {
    return Result.fail("stale-source");
  }

  if (projection.protected.some((span) => span.fromUtf16 <= from && from < span.toUtf16)) {
    return Result.fail("protected-range");
  }

  if (Option.isSome(target.anchor)) {
    const anchor = target.anchor.value;
    const resolved = resolveBlockAnchor(projection.targets, anchor);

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
  const resolved = resolveBlockAnchor(next.targets, newAnchor);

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
