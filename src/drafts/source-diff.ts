import { diffChars } from "diff";

export type SourceChange = { from: number; to: number; insert: string };

export function diffSource(source: string, replacement: string, offset = 0) {
  // Bound the effort on divergent documents such as large legacy tables.
  const chunks = diffChars(source, replacement, {
    maxEditLength: 10_000,
  });

  if (!chunks) return;

  const changes: SourceChange[] = [];
  let pending: SourceChange | undefined;

  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      pending = undefined;
      offset += chunk.value.length;
      continue;
    }

    if (!pending) {
      pending = { from: offset, to: offset, insert: "" };
      changes.push(pending);
    }

    if (chunk.added) {
      pending.insert += chunk.value;
    } else {
      offset += chunk.value.length;
      pending.to = offset;
    }
  }

  return changes;
}
