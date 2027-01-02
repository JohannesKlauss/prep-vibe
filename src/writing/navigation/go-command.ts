import { ChangeSet, MapMode } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import type { EditStep, NotePath, WorkspaceError } from "../../workspace/campaign-workspace";

export const nativeGoCommand = v.picklist([
  "follow",
  "return",
  "search-notes",
  "find-in-note",
  "command-palette",
]);

export type NativeGoCommand = v.InferOutput<typeof nativeGoCommand>;

export type GoCommand = Extract<NativeGoCommand, "follow" | "return">;

export type SourceSelection = { anchor: number; head: number };

export type ReturnPoint = {
  path: NotePath;
  selection: SourceSelection;
  view: "formatted";
  viewport: { lineOffset: number; topInset: number; scrollLeft: number };
  focus: "editor";
};

export type CapturedReturnPoint = { point: ReturnPoint; sourceLength: number };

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

export function captureReturnPoint(view: EditorView, path: NotePath): CapturedReturnPoint {
  // Measure before reading the final scroll position. CodeMirror can adjust
  // its scroll anchor while updating the height map for a pending viewport.
  const height = () => viewportTop(view) - view.documentTop;
  const before = height();
  const measured = view.lineBlockAtHeight(before);
  const top = height();
  const line = top === before ? measured : view.lineBlockAtHeight(top);
  const { anchor, head } = view.state.selection.main;

  return {
    point: {
      path,
      selection: { anchor, head },
      view: "formatted",
      viewport: {
        lineOffset: line.from,
        topInset: top - line.top,
        scrollLeft: view.scrollDOM.scrollLeft,
      },
      focus: "editor",
    },
    sourceLength: view.state.doc.length,
  };
}

export function mapReturnPoint(
  captured: CapturedReturnPoint,
  knownEdits: readonly EditStep[],
): Option.Option<ReturnPoint> {
  const { point } = captured;
  let { sourceLength } = captured;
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

    const collapsed = anchor !== head && nextAnchor === nextHead;

    if (collapsed) {
      return Option.none();
    }

    if (nextAnchor === null || nextHead === null) {
      return Option.none();
    }

    if (nextLine === null) {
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

function verticalDisplacement(view: EditorView, { lineOffset, topInset }: ReturnPoint["viewport"]) {
  return view.documentTop + view.lineBlockAt(lineOffset).top + topInset - viewportTop(view);
}

function applyViewport(view: EditorView, viewport: ReturnPoint["viewport"]) {
  view.scrollDOM.scrollTop += verticalDisplacement(view, viewport);
  view.scrollDOM.scrollLeft = viewport.scrollLeft;
}

function positionMatches(view: EditorView, point: ReturnPoint) {
  const { anchor, head } = view.state.selection.main;

  return (
    anchor === point.selection.anchor &&
    head === point.selection.head &&
    Math.abs(verticalDisplacement(view, point.viewport)) <= 1 &&
    Math.abs(view.scrollDOM.scrollLeft - point.viewport.scrollLeft) <= 1
  );
}

export async function restoreSelectionAndViewport(
  view: EditorView,
  point: ReturnPoint,
): Result.ResultAsync<void, NavigationError> {
  const { anchor, head } = point.selection;

  if (Math.max(anchor, head, point.viewport.lineOffset) > view.state.doc.length) {
    return restoreFailed();
  }

  view.dispatch({ selection: { anchor, head } });

  // The parked editor still has layout. Settle its viewport while the current
  // note stays visible and focused. Scrolling may trigger a wrap remeasure.
  const frame = () =>
    new Promise<void>((resolve) => {
      const animation = requestAnimationFrame(() => {
        clearTimeout(timeout);
        resolve();
      });

      // WKWebView suspends animation frames while its window is hidden.
      const timeout = setTimeout(() => {
        cancelAnimationFrame(animation);
        resolve();
      }, 50);
    });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await frame();
    applyViewport(view, point.viewport);
    await frame();

    if (positionMatches(view, point)) {
      return Result.succeed(undefined);
    }
  }

  return restoreFailed();
}

export function focusRestoredPosition(view: EditorView, point: ReturnPoint) {
  view.focus();
  applyViewport(view, point.viewport);

  return view.root.activeElement === view.contentDOM && positionMatches(view, point);
}
