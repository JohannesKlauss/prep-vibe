import { Result } from "@praha/byethrow";
import { caseFold } from "unicode-case-folding";
import {
  notePath,
  noteTitleFromPath,
  type NoteMove,
  type NotePath,
  type NoteTitle,
  type WorkspaceError,
} from "../../workspace/campaign-workspace";
import { parseNoteTitle } from "../creation/note-creation";

type MovePlan = { kind: "unchanged" } | { kind: "move"; move: NoteMove };

function filenameKey(filename: string) {
  return caseFold(filename.normalize()).normalize();
}

function folderPrefix(path: NotePath) {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

function destinationFor(from: NotePath, title: NoteTitle) {
  return Result.pipe(
    Result.parse(notePath, `${folderPrefix(from)}${title}${from.slice(-3)}`),
    Result.mapError(() => ({
      kind: "invalid-request" as const,
      message: "Choose a valid note filename.",
    })),
  );
}

function planMove(
  from: NotePath,
  to: NotePath,
  paths: readonly NotePath[],
): Result.Result<MovePlan, WorkspaceError> {
  if (from === to) return Result.succeed({ kind: "unchanged" });

  const folder = folderPrefix(from);
  const key = filenameKey(to.slice(folder.length));

  const conflict = paths.some((path) => {
    const siblingFolder = folderPrefix(path);

    return (
      path !== from &&
      siblingFolder === folder &&
      filenameKey(path.slice(siblingFolder.length)) === key
    );
  });

  return conflict
    ? Result.fail({ kind: "path-taken", path: to })
    : Result.succeed({ kind: "move", move: { from, to } });
}

export function planNoteMove(
  from: NotePath,
  rawTitle: string,
  paths: readonly NotePath[],
): Result.Result<MovePlan, WorkspaceError> {
  if (rawTitle.trim() && rawTitle === noteTitleFromPath(from))
    return Result.succeed({ kind: "unchanged" });

  return Result.pipe(
    parseNoteTitle(rawTitle),
    Result.mapError(() => ({
      kind: "invalid-request" as const,
      message: rawTitle.trim()
        ? "Use a visible note title without slashes or control characters."
        : "Enter a note title.",
    })),
    Result.andThen((title) => destinationFor(from, title)),
    Result.andThen((to) => planMove(from, to, paths)),
  );
}
