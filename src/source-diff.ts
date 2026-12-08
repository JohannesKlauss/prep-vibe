import { diffChars } from "diff";

export function diffSource(before: string, after: string, start = 0, maxEditLength = 10_000) {
  const chunks = diffChars(before, after, { maxEditLength });

  if (!chunks) return;

  const changes: { from: number; to: number; insert: string }[] = [];
  let previous: (typeof changes)[number] | undefined;
  let offset = start;

  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      previous = undefined;
      offset += chunk.value.length;
      continue;
    }

    if (!previous) {
      previous = { from: offset, to: offset, insert: "" };
      changes.push(previous);
    }

    if (chunk.added) {
      previous.insert += chunk.value;
    } else {
      offset += chunk.value.length;
      previous.to = offset;
    }
  }

  return changes;
}
