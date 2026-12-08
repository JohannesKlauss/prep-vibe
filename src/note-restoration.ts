import { Result } from "@praha/byethrow";
import { diffChars } from "diff";
import type { NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type {
  CommittedRewrite,
  DeleteReceipt,
  DeleteRestoreError,
  NoteRewrite,
} from "./note-deletion-contract";

type Unchanged = { before: number; after: number; length: number };

function unchangedEdges(before: string, after: string) {
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  let suffix = 0;

  while (prefix < max && before[prefix] === after[prefix]) prefix += 1;

  while (suffix < max - prefix && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix += 1;

  return [
    { before: 0, after: 0, length: prefix },
    { before: before.length - suffix, after: after.length - suffix, length: suffix },
  ].filter(({ length }) => length > 0);
}

function unchangedRanges(before: string, after: string) {
  const ranges: Unchanged[] = [];
  let from = 0;
  let to = 0;
  const chunks = diffChars(before, after, { maxEditLength: 2_000 });

  if (!chunks) return unchangedEdges(before, after);

  for (const chunk of chunks) {
    const length = chunk.value.length;

    if (chunk.added) {
      to += length;
    } else if (chunk.removed) {
      from += length;
    } else {
      ranges.push({ before: from, after: to, length });
      from += length;
      to += length;
    }
  }

  return ranges;
}

function uniquePosition(text: string, context: string, at: number) {
  return context.length > 0 && text.indexOf(context) === at && text.lastIndexOf(context) === at;
}

function lineEndingsIn(snapshot: Snapshot, from: number, to: number) {
  const first = snapshot.markdownLf.slice(0, from).split("\n").length - 1;
  const count = snapshot.markdownLf.slice(from, to).split("\n").length - 1;

  return snapshot.lineEndings.slice(first, first + count).join(",");
}

function includesEdit(
  { before, length }: Unchanged,
  { fromUtf16: from, toUtf16: to }: RangeEdit,
  sourceLength: number,
) {
  const end = before + length;

  if (from < before || to > end) return false;

  if (from !== to) return true;

  // An insertion at a changed boundary has two possible sides.
  return (from > before || before === 0) && (to < end || end === sourceLength);
}

function mapInverse(change: RangeEdit, base: Snapshot, current: Snapshot, unchanged: Unchanged[]) {
  const { fromUtf16: from, toUtf16: to } = change;

  const candidates = unchanged
    .filter((range) => includesEdit(range, change, base.markdownLf.length))
    .flatMap(({ before, after, length }) => {
      const contextFrom = Math.max(before, from - 48);
      const contextTo = Math.min(before + length, to + 48);
      const context = base.markdownLf.slice(contextFrom, contextTo);
      const shift = after - before;

      return uniquePosition(base.markdownLf, context, contextFrom) &&
        uniquePosition(current.markdownLf, context, contextFrom + shift)
        ? [shift]
        : [];
    });

  if (candidates.length !== 1) return;
  const shift = candidates[0];
  const fromUtf16 = from + shift;
  const toUtf16 = to + shift;

  if (lineEndingsIn(base, from, to) !== lineEndingsIn(current, fromUtf16, toUtf16)) return;

  return { ...change, fromUtf16, toUtf16 };
}

function sameEndings(change: RangeEdit, base: Snapshot, current: Snapshot) {
  const { fromUtf16: from, toUtf16: to } = change;

  return lineEndingsIn(base, from, to) === lineEndingsIn(current, from, to);
}

function rebase({ snapshot, inverse }: CommittedRewrite, current: Snapshot) {
  if (current.revision === snapshot.revision) return inverse;

  if (snapshot.markdownLf === current.markdownLf) {
    return inverse.every((change) => sameEndings(change, snapshot, current)) ? inverse : undefined;
  }

  const unchanged = unchangedRanges(snapshot.markdownLf, current.markdownLf);
  const changes: RangeEdit[] = [];

  for (const change of inverse) {
    const mapped = mapInverse(change, snapshot, current, unchanged);

    if (!mapped || (changes.at(-1)?.toUtf16 ?? 0) > mapped.fromUtf16) return;
    changes.push(mapped);
  }

  return changes;
}

export function restoreBlocked(paths: readonly NotePath[]): DeleteRestoreError {
  return {
    kind: "restore-blocked",
    paths,
    message: "Prep Vibe couldn’t safely restore the links in these notes.",
  };
}

export function planNoteRestoration(
  deletion: DeleteReceipt,
  sources: readonly Snapshot[],
): Result.Result<readonly NoteRewrite[], DeleteRestoreError> {
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const blocked: NotePath[] = [];
  const rewrites: NoteRewrite[] = [];

  for (const committed of deletion.rewrites) {
    const { path } = committed.snapshot;
    const source = byPath.get(path);
    const changes = source && rebase(committed, source);

    if (source && changes) rewrites.push({ base: { path, revision: source.revision }, changes });
    else blocked.push(path);
  }

  return blocked.length ? Result.fail(restoreBlocked(blocked)) : Result.succeed(rewrites);
}
