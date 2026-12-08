import { ChangeSet } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import type { NotePath, RangeEdit, Snapshot } from "./campaign-workspace";
import type {
  CommittedRewrite,
  DeleteReceipt,
  DeleteRestoreError,
  NoteRewrite,
} from "./note-deletion-contract";
import { inlineLinkSpans } from "./pfm-references";
import { range, replaceRanges } from "./pfm-tree";
import { diffSource } from "./source-diff";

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
  const changes = diffSource(before, after, 0, 2_000);

  if (!changes) return { ranges: unchangedEdges(before, after), limited: true };

  const ranges: Unchanged[] = [];
  ChangeSet.of(changes, before.length).iterGaps((before, after, length) =>
    ranges.push({ before, after, length }),
  );

  return { ranges, limited: false };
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

  // Only document edges and the interior of unchanged text have an unambiguous side.
  const firstInsertion = before + Number(before > 0);
  const lastInsertion = end - Number(end < sourceLength);

  return from >= firstInsertion && to <= lastInsertion;
}

function interiorAnchor(change: RangeEdit, base: Snapshot, current: Snapshot) {
  const before = Math.max(0, change.fromUtf16 - 48);
  const end = Math.min(base.markdownLf.length, change.toUtf16 + 48);
  const context = base.markdownLf.slice(before, end);
  const after = current.markdownLf.indexOf(context);
  const length = context.length;

  if (after < 0 || !includesEdit({ before, after, length }, change, base.markdownLf.length)) return;

  if (lineEndingsIn(base, before, end) !== lineEndingsIn(current, after, after + length)) return;

  return { before, after, length };
}

function mapInverse(
  change: RangeEdit,
  base: Snapshot,
  current: Snapshot,
  unchanged: ReturnType<typeof unchangedRanges>,
) {
  const { fromUtf16: from, toUtf16: to } = change;

  const aligned =
    unchanged.ranges.find((range) => includesEdit(range, change, base.markdownLf.length)) ??
    (unchanged.limited ? interiorAnchor(change, base, current) : undefined);

  if (!aligned) return;

  const { before, after, length } = aligned;
  const contextFrom = Math.max(before, from - 48);
  const contextTo = Math.min(before + length, to + 48);
  const context = base.markdownLf.slice(contextFrom, contextTo);
  const shift = after - before;

  if (!uniquePosition(base.markdownLf, context, contextFrom)) return;

  if (!uniquePosition(current.markdownLf, context, contextFrom + shift)) return;

  const fromUtf16 = from + shift;
  const toUtf16 = to + shift;

  if (lineEndingsIn(base, from, to) !== lineEndingsIn(current, fromUtf16, toUtf16)) return;

  return { ...change, fromUtf16, toUtf16 };
}

function sameEndings(change: RangeEdit, base: Snapshot, current: Snapshot) {
  const { fromUtf16: from, toUtf16: to } = change;

  return lineEndingsIn(base, from, to) === lineEndingsIn(current, from, to);
}

function restoredLinkSignature({ markdownLf }: Snapshot, changes: readonly RangeEdit[]) {
  let shift = 0;

  const inserted = changes.map(({ fromUtf16, toUtf16, insertLf }) => {
    const start = fromUtf16 + shift;
    shift += insertLf.length - (toUtf16 - fromUtf16);

    return range(start, start + insertLf.length);
  });

  const after = replaceRanges(
    markdownLf,
    changes.map((edit) => ({ span: edit, replace: () => edit.insertLf })),
  );

  if (after === undefined) return;

  const links = inlineLinkSpans(after);

  const restored = inserted.map(({ fromUtf16: start, toUtf16: end }) => {
    const offsets = links.flatMap(({ fromUtf16, toUtf16 }) =>
      start <= fromUtf16 && toUtf16 <= end ? [`${fromUtf16 - start}:${toUtf16 - start}`] : [],
    );

    return [...new Set(offsets)].sort((left, right) => left.localeCompare(right));
  });

  return JSON.stringify(restored);
}

function restoresSameLinks(
  committed: CommittedRewrite,
  current: Snapshot,
  changes: readonly RangeEdit[],
) {
  try {
    const expected = restoredLinkSignature(committed.snapshot, committed.inverse);

    return expected !== undefined && expected === restoredLinkSignature(current, changes);
  } catch {
    return false;
  }
}

function rebase(committed: CommittedRewrite, current: Snapshot) {
  const { snapshot, inverse } = committed;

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

  return restoresSameLinks(committed, current, changes) ? changes : undefined;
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
