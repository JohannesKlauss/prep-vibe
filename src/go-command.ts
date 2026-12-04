import { ChangeSet, MapMode } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import type { EditStep, NotePath, WorkspaceError } from "./campaign-workspace";

export const goCommand = v.picklist(["follow", "return"]);
export type GoCommand = v.InferOutput<typeof goCommand>;

export type SourceSelection = { anchor: number; head: number };

export type ReturnPoint = {
  path: NotePath;
  selection: SourceSelection;
  view: "formatted";
  viewport: { lineOffset: number; topInset: number; scrollLeft: number };
  focus: "editor";
};

export type NavigationError = WorkspaceError | { kind: "restore-failed"; message: string };

export function restoreFailed(): Result.Result<never, NavigationError> {
  return Result.fail({
    kind: "restore-failed",
    message: "Prep Vibe couldn’t restore the draft position. You can try Return again.",
  });
}

function viewportTop(view: EditorView) {
  return view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop;
}

export function captureReturnPoint(view: EditorView, path: NotePath): ReturnPoint {
  // Measure before reading the final scroll position. CodeMirror can adjust
  // its scroll anchor while updating the height map for a pending viewport.
  const height = () => viewportTop(view) - view.documentTop;
  const before = height();
  const measured = view.lineBlockAtHeight(before);
  const top = height();
  const line = top === before ? measured : view.lineBlockAtHeight(top);
  const { anchor, head } = view.state.selection.main;

  return {
    path,
    selection: { anchor, head },
    view: "formatted",
    viewport: {
      lineOffset: line.from,
      topInset: top - line.top,
      scrollLeft: view.scrollDOM.scrollLeft,
    },
    focus: "editor",
  };
}

export function mapReturnPoint(
  point: ReturnPoint,
  sourceLength: number,
  knownEdits: readonly EditStep[],
): Option.Option<ReturnPoint> {
  let { anchor, head } = point.selection;
  let { lineOffset } = point.viewport;

  for (const step of knownEdits) {
    const changes = ChangeSet.of(
      step.changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
        from: fromUtf16,
        to: toUtf16,
        insert: insertLf,
      })),
      sourceLength,
    );
    const nextAnchor = changes.mapPos(anchor, 1, MapMode.TrackDel);
    const nextHead = changes.mapPos(head, 1, MapMode.TrackDel);
    const nextLine = changes.mapPos(lineOffset, 1, MapMode.TrackDel);

    if (
      nextAnchor === null ||
      nextHead === null ||
      nextLine === null ||
      (anchor !== head && nextAnchor === nextHead)
    ) {
      return Option.none();
    }

    anchor = nextAnchor;
    head = nextHead;
    lineOffset = nextLine;
    sourceLength = changes.newLength;
  }

  return Option.some({
    ...point,
    selection: { anchor, head },
    viewport: { ...point.viewport, lineOffset },
  });
}

export async function restoreSelectionAndViewport(
  view: EditorView,
  point: ReturnPoint,
): Result.ResultAsync<void, NavigationError> {
  const { anchor, head } = point.selection;
  const { lineOffset, topInset, scrollLeft } = point.viewport;

  if (Math.max(anchor, head, lineOffset) > view.state.doc.length) {
    return restoreFailed();
  }

  view.dispatch({ selection: { anchor, head } });

  const { scrollDOM } = view;
  const targetTop = () => view.documentTop + view.lineBlockAt(lineOffset).top + topInset;

  // Allow CodeMirror to measure the visible editor after the session is revealed.
  // A scroll can itself trigger a viewport remeasure when the note wraps.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  function applyViewport() {
    scrollDOM.scrollTop += targetTop() - viewportTop(view);
    scrollDOM.scrollLeft = scrollLeft;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await frame();
    applyViewport();
    await frame();

    const selection = view.state.selection.main;

    if (
      selection.anchor === anchor &&
      selection.head === head &&
      Math.abs(targetTop() - viewportTop(view)) <= 1 &&
      Math.abs(scrollDOM.scrollLeft - scrollLeft) <= 1
    ) {
      view.focus();
      applyViewport();

      if (view.root.activeElement === view.contentDOM) {
        return Result.succeed(undefined);
      }
    }
  }

  return restoreFailed();
}
